package io.github.hsoc.outlink.wear.data

/**
 * Decides which phone bridge may write watch content.
 *
 * The watch may be offline while the phone is disabled, wiped or re-enabled, so
 * snapshots and events can arrive late and out of order. Content is accepted
 * only for the current bridge id; rotating to a new id retires the previous one
 * so a delayed payload from the old session cannot be adopted again.
 *
 * Pure Kotlin: the DataStore-facing repository persists [retiredIds] after each
 * change, and this class can be tested without Android or Play services.
 */
internal class BridgeLedger(private val maxRetired: Int = 16) {
  /** The id currently allowed to write content. */
  @Volatile
  var accepted: String? = null
    private set

  private val retired = LinkedHashSet<String>()

  @Volatile private var generation = 0L

  /** Stamp for asynchronous work; [accepts] rejects it after a purge or rotation. */
  fun stamp(): Long = generation

  /** Called whenever mirrored content is discarded. */
  fun invalidate() {
    generation += 1
  }

  /** True only while no purge or bridge rotation happened since [stamp] was taken. */
  fun accepts(stamp: Long, bridgeId: String): Boolean = stamp == generation && accepted == bridgeId

  /** Restores the persisted state after process death. */
  fun restore(accepted: String?, retiredIds: Set<String>) {
    this.accepted = accepted?.takeIf { it.isNotBlank() }
    retired.clear()
    for (id in retiredIds) addRetired(id)
  }

  /** Bounded set to persist alongside the accepted id. */
  fun retiredIds(): Set<String> = LinkedHashSet(retired)

  fun isRetired(id: String): Boolean = id in retired

  /**
   * Offers an envelope's bridge id.
   *
   * [Decision.IGNORED] means the payload is blank or retired, [Decision.UNCHANGED]
   * means it belongs to the accepted bridge, and [Decision.ACCEPTED] means it is
   * a new bridge whose caller must purge the previous mirror first.
   */
  fun offer(id: String): Decision = when {
    id.isBlank() || id in retired -> Decision.IGNORED
    accepted == id -> Decision.UNCHANGED
    else -> {
      // Rotating away invalidates work started against the previous bridge.
      if (accepted != null) generation += 1
      accepted?.let(::addRetired)
      accepted = id
      Decision.ACCEPTED
    }
  }

  /** Returns true when this retired the currently accepted bridge. */
  fun retire(id: String): Boolean {
    if (id.isBlank()) return false
    addRetired(id)
    if (accepted != id) return false
    accepted = null
    return true
  }

  fun retireAccepted(): Boolean = accepted?.let(::retire) ?: false

  fun clearAccepted() {
    accepted = null
  }

  private fun addRetired(id: String) {
    retired.add(id)
    while (retired.size > maxRetired) retired.remove(retired.first())
  }

  enum class Decision { IGNORED, UNCHANGED, ACCEPTED }
}
