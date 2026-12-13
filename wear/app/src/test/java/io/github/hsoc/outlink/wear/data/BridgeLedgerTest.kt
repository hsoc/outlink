package io.github.hsoc.outlink.wear.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BridgeLedgerTest {
  @Test
  fun `late payload from a retired bridge is ignored`() {
    val ledger = BridgeLedger()
    assertEquals(BridgeLedger.Decision.ACCEPTED, ledger.offer("bridge-a"))
    assertEquals(BridgeLedger.Decision.UNCHANGED, ledger.offer("bridge-a"))

    assertTrue(ledger.retire("bridge-a"))
    assertNull(ledger.accepted)
    assertTrue(ledger.isRetired("bridge-a"))
    // A delayed snapshot or event from the old session must not be adopted.
    assertEquals(BridgeLedger.Decision.IGNORED, ledger.offer("bridge-a"))
  }

  @Test
  fun `rotation retires the previous id and keeps the new one current`() {
    val ledger = BridgeLedger()
    assertEquals(BridgeLedger.Decision.ACCEPTED, ledger.offer("bridge-a"))
    assertEquals(BridgeLedger.Decision.ACCEPTED, ledger.offer("bridge-b"))

    assertEquals("bridge-b", ledger.accepted)
    assertTrue(ledger.isRetired("bridge-a"))
    assertEquals(BridgeLedger.Decision.IGNORED, ledger.offer("bridge-a"))
    assertEquals(BridgeLedger.Decision.UNCHANGED, ledger.offer("bridge-b"))
  }

  @Test
  fun `blank ids are ignored`() {
    val ledger = BridgeLedger()
    assertEquals(BridgeLedger.Decision.IGNORED, ledger.offer(""))
    assertNull(ledger.accepted)
    assertFalse(ledger.retire(""))
  }

  @Test
  fun `retiring another id leaves the accepted bridge intact`() {
    val ledger = BridgeLedger()
    ledger.offer("bridge-a")
    assertFalse(ledger.retire("bridge-b"))
    assertEquals("bridge-a", ledger.accepted)
    assertTrue(ledger.isRetired("bridge-b"))
  }

  @Test
  fun `retiring the accepted id clears it`() {
    val ledger = BridgeLedger()
    ledger.offer("bridge-a")
    assertTrue(ledger.retireAccepted())
    assertNull(ledger.accepted)
    assertTrue(ledger.isRetired("bridge-a"))
    assertFalse(ledger.retireAccepted())
  }

  @Test
  fun `persisted retirement state survives a restart`() {
    val ledger = BridgeLedger()
    ledger.restore("bridge-b", setOf("bridge-a"))
    assertEquals("bridge-b", ledger.accepted)
    assertEquals(setOf("bridge-a"), ledger.retiredIds())
    assertEquals(BridgeLedger.Decision.IGNORED, ledger.offer("bridge-a"))
    assertEquals(BridgeLedger.Decision.UNCHANGED, ledger.offer("bridge-b"))
  }

  @Test
  fun `an in-flight result is rejected after a purge`() {
    val ledger = BridgeLedger()
    ledger.offer("bridge-a")
    val stamp = ledger.stamp()
    assertTrue(ledger.accepts(stamp, "bridge-a"))

    ledger.invalidate()
    assertFalse(ledger.accepts(stamp, "bridge-a"))
    assertTrue(ledger.accepts(ledger.stamp(), "bridge-a"))
  }

  @Test
  fun `an in-flight result is rejected after the bridge rotates`() {
    val ledger = BridgeLedger()
    ledger.offer("bridge-a")
    val stamp = ledger.stamp()
    ledger.offer("bridge-b")

    assertFalse(ledger.accepts(stamp, "bridge-a"))
    assertTrue(ledger.accepts(ledger.stamp(), "bridge-b"))
  }

  @Test
  fun `retired ids stay bounded across many rotations`() {
    val ledger = BridgeLedger(maxRetired = 3)
    repeat(10) { ledger.offer("bridge-$it") }
    assertEquals(3, ledger.retiredIds().size)
    assertTrue(ledger.isRetired("bridge-8"))
  }
}
