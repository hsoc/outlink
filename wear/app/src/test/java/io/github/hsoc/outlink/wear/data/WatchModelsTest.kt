package io.github.hsoc.outlink.wear.data

import io.github.hsoc.outlink.wear.Protocol
import io.github.hsoc.outlink.wear.data.WatchConversation.Kind
import io.github.hsoc.outlink.wear.data.WatchConversation.Transport
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchModelsTest {
  @Test
  fun `conversation ids match the phone derivation`() {
    assertEquals(
      "mesh:dm:0123456789abcdef",
      WatchConversation(Kind.DM, Transport.MESH, peer = "0123456789abcdef").id,
    )
    assertEquals(
      "geo:u4pruyd:dm:peer",
      WatchConversation(Kind.DM, Transport.GEO, area = "u4pruyd", peer = "peer").id,
    )
    assertEquals("mesh:public", WatchConversation(Kind.PUBLIC, Transport.MESH).id)
    assertEquals("mesh:group:abc", WatchConversation(Kind.GROUP, Transport.MESH, group = "abc").id)
  }

  @Test
  fun `conversation parsing validates each transport`() {
    val mesh = WatchConversation.parse(JSONObject("""{"kind":"dm","transport":"mesh","peer":"ABCDEF0123456789"}"""))
    assertEquals("abcdef0123456789", mesh?.peer)

    assertNull(WatchConversation.parse(JSONObject("""{"kind":"dm","transport":"mesh","peer":"abc"}""")))
    assertNull(WatchConversation.parse(JSONObject("""{"kind":"dm","transport":"geo","area":"u4pruyd","peer":"abc"}""")))
    assertNull(WatchConversation.parse(JSONObject("""{"kind":"public","transport":"geo"}""")))
    assertNull(WatchConversation.parse(JSONObject("""{"kind":"public","transport":"other"}""")))

    val group = WatchConversation.parse(JSONObject("""{"kind":"group","transport":"mesh","group":"ABCDEF0123456789"}"""))
    assertEquals("abcdef0123456789", group?.group)
    assertFalse(WatchConversation(Kind.PUBLIC, Transport.MESH).replyable)
    assertTrue(WatchConversation(Kind.DM, Transport.MESH, peer = "0123456789abcdef").replyable)
  }

  @Test
  fun `snapshot parses metadata and ignores invalid entries`() {
    val raw = """
      {"schema":1,"bridgeId":"abc","generatedAt":1000,"conversations":[
        {"id":"mesh:dm:0123456789abcdef","conversation":{"kind":"dm","transport":"mesh","peer":"0123456789abcdef"},
         "label":"Ada","unread":2,"activity":900,"expiresAt":5000,"replyable":true,"state":"ready"},
        {"conversation":{"kind":"dm","transport":"mesh","peer":"bad"},"label":"ignored"},
        {"conversation":{"kind":"public","transport":"mesh"},"label":"Nearby","unread":0,"activity":800,
         "expiresAt":5000,"replyable":false,"state":"paused"}
      ]}
    """.trimIndent()
    val snapshot = WatchSnapshot.parse(raw, 1000L)
    assertNotNull(snapshot)
    assertEquals("abc", snapshot!!.bridgeId)
    assertEquals(2, snapshot.conversations.size)
    assertEquals("Ada", snapshot.conversations[0].label)
    assertEquals(2, snapshot.conversations[0].unread)
    assertEquals("mesh:dm:0123456789abcdef", snapshot.conversations[0].id)
    assertFalse(snapshot.conversations[1].replyable)
    assertEquals(RouteState.PAUSED, snapshot.conversations[1].state)

    assertNull(WatchSnapshot.parse("""{"schema":2,"bridgeId":"abc","conversations":[]}""", 1000L))
    assertNull(WatchSnapshot.parse("""{"schema":1,"bridgeId":"","conversations":[]}""", 1000L))
  }

  @Test
  fun `thread parsing caps messages and redacts bearer text`() {
    val messages = (0 until 60).joinToString(",") { index ->
      """{"id":"m$index","sender":"Ada","text":"hello $index","timestamp":$index,"outgoing":false}"""
    }
    val raw = """
      {"conversation":{"kind":"dm","transport":"mesh","peer":"0123456789abcdef"},
       "generatedAt":1000,"messages":[
         {"id":"cashu","sender":"Ada","text":"OLC1:secret","timestamp":50,"outgoing":false},
         $messages
       ]}
    """.trimIndent()
    val thread = WatchThread.parse(JSONObject(raw), 2000L)
    assertNotNull(thread)
    assertEquals(Protocol.MAX_THREAD_MESSAGES, thread!!.messages.size)
    assertEquals(Protocol.CASHU_PLACEHOLDER, thread.messages.first().text)
    assertEquals(2000L, thread.receivedAt)
  }

  @Test
  fun `events parse each body and reject unknown types`() {
    val alert = WatchEvent.parse(
      JSONObject(
        """{"type":"alert","conversation":{"kind":"public","transport":"mesh"},
           "messageId":"m1","sender":"Ada","text":"hi","timestamp":10,"kind":"public"}""",
      ),
      1000L,
    )
    assertTrue(alert is WatchEvent.Alert)
    assertEquals("Ada", (alert as WatchEvent.Alert).sender)

    val delivery = WatchEvent.parse(
      JSONObject(
        """{"type":"delivery","conversation":{"kind":"dm","transport":"mesh","peer":"0123456789abcdef"},
           "messageId":"m1","commandId":"cmd-1","status":"failed","reason":"send-failed"}""",
      ),
      1000L,
    )
    assertTrue(delivery is WatchEvent.DeliveryEvent)
    assertEquals(Delivery.FAILED, (delivery as WatchEvent.DeliveryEvent).status)

    assertNull(
      WatchEvent.parse(
        JSONObject("""{"type":"unknown","conversation":{"kind":"public","transport":"mesh"}}"""),
        1000L,
      ),
    )
  }

  @Test
  fun `commands carry the envelope and reply text`() {
    val conversation = WatchConversation(Kind.DM, Transport.MESH, peer = "0123456789abcdef")
    val command = WatchCommands.build(
      bridgeId = "abc",
      type = "send",
      conversation = conversation,
      text = "hello",
      now = 1234L,
      id = "cmd-test",
    )
    val json = JSONObject(command.json)
    assertEquals(1, json.getInt("schema"))
    assertEquals("abc", json.getString("bridgeId"))
    assertEquals("cmd-test", json.getString("id"))
    assertEquals("send", json.getString("type"))
    assertEquals(1234L, json.getLong("createdAt"))
    assertEquals("hello", json.getString("text"))
    assertEquals("0123456789abcdef", json.getJSONObject("conversation").getString("peer"))
  }

  @Test
  fun `responses accept the native inactive placeholder but not a wrong id`() {
    val inactive = WatchResponse.parse(
      """{"schema":1,"bridgeId":"","id":"unknown","ok":false,"reason":"phone-app-inactive"}""",
      expectedId = "cmd-1",
      now = 1000L,
    )
    assertNotNull(inactive)
    assertEquals("phone-app-inactive", inactive!!.reason)

    assertNull(
      WatchResponse.parse(
        """{"schema":1,"bridgeId":"abc","id":"cmd-2","ok":true}""",
        expectedId = "cmd-1",
        now = 1000L,
      ),
    )

    assertNull(
      WatchResponse.parse(
        """{"schema":1,"bridgeId":"","id":"cmd-1","ok":true}""",
        expectedId = "cmd-1",
        now = 1000L,
      ),
    )
  }

  @Test
  fun `responses can carry a bounded thread`() {
    val raw = """
      {"schema":1,"bridgeId":"abc","id":"cmd-1","ok":true,
       "thread":{"conversation":{"kind":"dm","transport":"mesh","peer":"0123456789abcdef"},
         "generatedAt":1000,"messages":[
           {"id":"m1","sender":"Ada","text":"hi","timestamp":10,"outgoing":false,"delivery":"read"}
         ]}}
    """.trimIndent()
    val response = WatchResponse.parse(raw, "cmd-1", 2000L)
    assertNotNull(response)
    assertTrue(response!!.ok)
    assertEquals(1, response.thread!!.messages.size)
    assertEquals(Delivery.READ, response.thread.messages.first().delivery)
  }
}
