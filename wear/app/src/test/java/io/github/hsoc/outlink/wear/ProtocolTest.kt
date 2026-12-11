package io.github.hsoc.outlink.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolTest {
  @Test
  fun `utf8 length counts bytes not code units`() {
    assertEquals(2, Protocol.utf8Length("é"))
    assertEquals(4, Protocol.utf8Length("😀"))
  }

  @Test
  fun `sanitize reply strips control characters`() {
    assertEquals("hello", Protocol.sanitizeReply("\u0000hello\u0007"))
    assertEquals("hi there", Protocol.sanitizeReply("  hi there  "))
  }

  @Test
  fun `cashu and group commands are detected`() {
    assertTrue(Protocol.containsCashuToken("OLC1:abc"))
    assertTrue(Protocol.containsCashuToken("cashuAabc"))
    assertTrue(Protocol.containsCashuToken("pay cashuBabc now"))
    assertFalse(Protocol.containsCashuToken("cashu"))
    assertTrue(Protocol.isGroupCommand("/group add"))
    assertTrue(Protocol.isGroupCommand("/GROUP"))
    assertFalse(Protocol.isGroupCommand("/groupie"))
  }

  @Test
  fun `truncate never splits a surrogate pair`() {
    val value = "😀😀😀"
    assertEquals("😀", Protocol.truncate(value, 3))
    assertEquals(value, Protocol.truncate(value, 6))
  }

  @Test
  fun `safe text replaces bearer and attachment content`() {
    assertEquals(Protocol.CASHU_PLACEHOLDER, Protocol.safeText("OLC1:secret", 80))
    assertEquals(Protocol.ATTACHMENT_PLACEHOLDER, Protocol.safeText("[attachment]", 80))
    assertEquals("hello", Protocol.safeText("hello", 80))
  }
}
