package io.github.hsoc.outlink.proximity

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.annotation.SuppressLint
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.os.SystemClock
import android.util.Log
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID
import java.util.zip.Inflater
import kotlin.math.max
import kotlin.math.min
import kotlin.random.Random

private val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
private const val DEFAULT_ATT_MTU = 23
private const val MAXIMUM_ATT_MTU = 517
private const val ATT_CHARACTERISTIC_OVERHEAD_BYTES = 3
private const val GATT_MAXIMUM_ATTRIBUTE_VALUE_BYTES = 512
private const val MAXIMUM_WIRE_BYTES = 128 * 1024

internal fun maximumGattFrameSize(mtu: Int): Int = min(
  GATT_MAXIMUM_ATTRIBUTE_VALUE_BYTES,
  mtu - ATT_CHARACTERISTIC_OVERHEAD_BYTES,
)

@SuppressLint("MissingPermission")
class ExpoProximityModule : Module() {
  private val SERVICE_UUID = UUID.fromString("F47B5E2D-4A9E-4C5A-9B3F-8E1D2C3A4B5C")
  private val MAILBOX_UUID = UUID.fromString("A1B2C3D4-E5F6-4A5B-8C9D-0E1F2A3B4C5D")
  private val liveAudio = LiveVoiceAudio()
  @Volatile private var voiceForeground = true
  private val handler = Handler(Looper.getMainLooper())
  private var gattServer: BluetoothGattServer? = null
  private var serverMailbox: BluetoothGattCharacteristic? = null
  private val gatts = mutableMapOf<String, BluetoothGatt>()
  private val mailboxes = mutableMapOf<String, BluetoothGattCharacteristic>()
  private val subscribedDevices = mutableMapOf<String, android.bluetooth.BluetoothDevice>()
  private val mtuByEndpoint = mutableMapOf<String, Int>()
  private val signalEmittedAtByEndpoint = mutableMapOf<String, Long>()
  private val writeQueues = mutableMapOf<String, ArrayDeque<ByteArray>>()
  private val writePromises = mutableMapOf<String, Promise>()
  private val connectionGenerations = mutableMapOf<String, Long>()
  private var nextConnectionGeneration = 0L
  private var activeServerCallback: BluetoothGattServerCallback? = null
  private val activeConnectionEndpoints = mutableSetOf<String>()
  private var scanStopRunnable: Runnable? = null
  private var scanCallback: ScanCallback? = null
  private var scanStartPromise: Promise? = null
  private var scanStartConfirmation: Runnable? = null
  private val isScanning get() = discoveryConnections.isScanning
  private var advertiseCallback: AdvertiseCallback? = null
  private var advertiseStartPromise: Promise? = null
  private var advertiseStartTimeout: Runnable? = null
  private val discoveryConnections = DiscoveryConnectionQueue(
    schedule = { task, delayMs -> handler.postDelayed(task, delayMs) },
    cancel = { task -> handler.removeCallbacks(task) },
  )

  private val manager: BluetoothManager?
    get() = appContext.reactContext?.getSystemService(BluetoothManager::class.java)
  private val adapter get() = manager?.adapter

  override fun definition() = ModuleDefinition {
    Name("ExpoProximity")

    View(PreciseLocationButtonView::class) {
      Events("onLocationPermission")
    }
    AsyncFunction("copyTextAsync") { text: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("Application unavailable")
      val clipboard = context.getSystemService(ClipboardManager::class.java) ?: throw IllegalStateException("Clipboard unavailable")
      clipboard.setPrimaryClip(ClipData.newPlainText("Outlink", text))
    }
    AsyncFunction("backgroundRunningAsync") { ConnectivityService.running }
    AsyncFunction("backgroundTokenAsync") { ConnectivityService.token }
    AsyncFunction("stopBackgroundAsync") {
      appContext.reactContext?.let { ConnectivityService.stopFromApp(it) }
      Unit
    }
    AsyncFunction("startBackgroundAsync") { title: String, body: String, stop: String, mesh: Boolean, internet: Boolean, promise: Promise ->
      handler.post {
        val context = appContext.reactContext
        if (context == null || appContext.currentActivity == null) {
          promise.reject("ERR_BACKGROUND", "Open Outlink to start background connectivity", null)
        } else {
          try {
            val intent = Intent(context, ConnectivityService::class.java)
              .putExtra("mesh", mesh).putExtra("internet", internet)
              .putExtra("title", title.take(128)).putExtra("body", body.take(256)).putExtra("stop", stop.take(64))
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
            val deadline = SystemClock.elapsedRealtime() + 5_000L
            fun confirm() {
              if (ConnectivityService.running && ConnectivityService.modes == ((if (mesh) 1 else 0) or (if (internet) 2 else 0))) promise.resolve()
              else if (SystemClock.elapsedRealtime() >= deadline) {
                ConnectivityService.stopFromApp(context)
                promise.reject("ERR_BACKGROUND", "Background connectivity could not start; check notifications and connection permissions", null)
              } else handler.postDelayed({ confirm() }, 50L)
            }
            confirm()
          } catch (error: Exception) {
            promise.reject("ERR_BACKGROUND", "Background connectivity could not start", error)
          }
        }
      }
    }
    OnActivityEntersForeground { voiceForeground = true }
    OnActivityEntersBackground { voiceForeground = false; liveAudio.stopCapture(); liveAudio.stopPlayback() }
    OnDestroy {
      liveAudio.stopCapture(); liveAudio.stopPlayback()
      appContext.reactContext?.let { ConnectivityService.stopFromApp(it) }
    }

    Events("onPeer", "onSignal", "onMessage", "onConnection", "onBluetoothState", "onVoiceFrame")

    AsyncFunction("startVoiceCaptureAsync") { token: Int ->
      check(voiceForeground) { "Live voice requires foreground" }
      liveAudio.start { frame ->
        sendEvent("onVoiceFrame", mapOf("token" to token, "frame" to Base64.encodeToString(frame, Base64.NO_WRAP)))
      }
    }
    AsyncFunction("stopVoiceCaptureAsync") { liveAudio.stopCapture() }
    AsyncFunction("playVoiceFrameAsync") { frame: String ->
      require(frame.length <= 684)
      if (voiceForeground) liveAudio.play(Base64.decode(frame, Base64.DEFAULT))
    }
    AsyncFunction("stopVoicePlaybackAsync") { liveAudio.stopPlayback() }

    AsyncFunction("configureProtocolAsync") { mode: String, promise: Promise ->
      handler.post {
        if (mode != "bitchat" || gattServer != null || activeConnectionEndpoints.isNotEmpty()) {
          promise.reject("ERR_PROXIMITY_MODE", "Stop Bluetooth before changing protocol.", null)
        } else { promise.resolve() }
      }
    }
    AsyncFunction("maximumFrameSizeAsync") { endpoint: String, promise: Promise ->
      handler.post { promise.resolve(maximumGattFrameSize(mtuByEndpoint[endpoint.drop(2)] ?: DEFAULT_ATT_MTU)) }
    }
    AsyncFunction("inflateRawAsync") { value: String, size: Int ->
      require(size in 1..128 * 1024) { "Invalid compressed size" }
      val compressed = Base64.decode(value, Base64.NO_WRAP)
      require(compressed.size <= 128 * 1024) { "Compressed payload too large" }
      val inflater = Inflater(true)
      try {
        inflater.setInput(compressed)
        val output = ByteArray(size + 1)
        val count = inflater.inflate(output)
        require(count == size && inflater.finished() && inflater.remaining == 0) { "Invalid compressed payload" }
        Base64.encodeToString(output.copyOf(size), Base64.NO_WRAP)
      } finally { inflater.end() }
    }

    AsyncFunction("startAdvertisingAsync") { promise: Promise ->
      handler.post {
        try {
          openServerAndAdvertise(promise)
        } catch (error: Exception) {
          promise.reject("ERR_PROXIMITY_START", error.message, error)
        }
      }
    }

    AsyncFunction("startScanAsync") { scanDurationMs: Int, promise: Promise ->
      handler.post {
        try {
          startScan(scanDurationMs, promise)
        } catch (error: Exception) {
          promise.reject("ERR_PROXIMITY_SCAN", error.message, error)
        }
      }
    }

    AsyncFunction("stopScanAsync") { promise: Promise ->
      handler.post {
        stopScan()
        promise.resolve()
      }
    }

    AsyncFunction("stopSessionAsync") { promise: Promise ->
      handler.post {
        // The shared messaging lifecycle owns background service shutdown.
        stopScan()
        discoveryConnections.stopSession()
        rejectAllWrites("ERR_PROXIMITY_STOPPED", "The nearby session stopped.")
        val callback = advertiseCallback
        advertiseCallback = null
        finishAdvertiseStart("Nearby advertising was stopped.")
        if (callback != null) adapter?.bluetoothLeAdvertiser?.stopAdvertising(callback)
        gatts.values.forEach { it.close() }
        gatts.clear()
        mailboxes.clear()
        subscribedDevices.clear()
        serverMailbox = null
        mtuByEndpoint.clear()
        signalEmittedAtByEndpoint.clear()
        activeConnectionEndpoints.clear()
        connectionGenerations.clear()
        activeServerCallback = null
        gattServer?.close()
        gattServer = null
        promise.resolve()
      }
    }

    AsyncFunction("disconnectAsync") { endpointId: String, promise: Promise ->
      handler.post {
        val rawEndpoint = endpointId.drop(2)
        discoveryConnections.remove(rawEndpoint)
        rejectWrite(endpointId, "ERR_PROXIMITY_DISCONNECTED", "The nearby peer disconnected.")
        if (endpointId.startsWith("c:")) {
          activeConnectionEndpoints.remove(endpointId)
          mailboxes.remove(rawEndpoint)
          mtuByEndpoint.remove(rawEndpoint)
          signalEmittedAtByEndpoint.remove(rawEndpoint)
          connectionGenerations.remove(endpointId)
          gatts.remove(rawEndpoint)?.let {
            it.disconnect()
            it.close()
          }
        } else if (endpointId.startsWith("p:")) {
          subscribedDevices.remove(endpointId)?.let { device ->
            gattServer?.cancelConnection(device)
          }
        }
        promise.resolve()
      }
    }

    AsyncFunction("sendAsync") { endpointId: String, payload: String, promise: Promise ->
      handler.post {
        val bytes = try {
          Base64.decode(payload, Base64.NO_WRAP)
        } catch (error: IllegalArgumentException) {
          promise.reject("ERR_PROXIMITY_PACKET", "The nearby packet is not valid base64.", error)
          return@post
        }
        if (bytes.size > MAXIMUM_WIRE_BYTES) {
          promise.reject("ERR_PROXIMITY_TOO_LARGE", "The nearby message is too large.", null)
          return@post
        }
        if (endpointId in writeQueues || endpointId in writePromises) {
          promise.reject("ERR_PROXIMITY_BUSY", "Another nearby message is already being sent to this peer.", null)
          return@post
        }
        val rawEndpoint = endpointId.drop(2)
        val negotiatedMtu = mtuByEndpoint[rawEndpoint] ?: DEFAULT_ATT_MTU
        val maximumFrameSize = maximumGattFrameSize(negotiatedMtu)
        if (maximumFrameSize <= 0) {
          promise.reject("ERR_PROXIMITY_MTU", "The negotiated BLE MTU is too small.", null)
          return@post
        }
        if (bytes.size > maximumFrameSize) {
          promise.reject("ERR_PROXIMITY_TOO_LARGE", "The Bitchat frame exceeds the negotiated BLE MTU.", null)
          return@post
        }
        val queue = ArrayDeque<ByteArray>()
        queue.add(bytes)
        writeQueues[endpointId] = queue
        writePromises[endpointId] = promise
        if (endpointId.startsWith("c:")) {
          val gatt = gatts[rawEndpoint]
          val mailbox = mailboxes[rawEndpoint]
          if (gatt == null || mailbox == null) {
            writeQueues.remove(endpointId)
            writePromises.remove(endpointId)
            promise.reject("ERR_PROXIMITY_OFFLINE", "The nearby peer is not connected.", null)
            return@post
          }
          writeNext(endpointId, gatt, mailbox)
        } else if (endpointId.startsWith("p:") && subscribedDevices[endpointId] != null) {
          indicateNext(endpointId)
        } else {
          writeQueues.remove(endpointId)
          writePromises.remove(endpointId)
          promise.reject("ERR_PROXIMITY_OFFLINE", "The nearby peer is not connected.", null)
        }
      }
    }
  }

  private fun openServerAndAdvertise(promise: Promise) {
    val bluetoothManager = manager ?: error("Bluetooth is unavailable")
    val bluetoothAdapter = adapter ?: error("Bluetooth is unavailable")
    sendEvent("onBluetoothState", mapOf("state" to if (bluetoothAdapter.isEnabled) "poweredOn" else "poweredOff"))
    if (!bluetoothAdapter.isEnabled) error("Bluetooth is powered off")
    if (gattServer == null) {
      val callback = newServerCallback()
      val server = bluetoothManager.openGattServer(appContext.reactContext, callback)
      val service = BluetoothGattService(SERVICE_UUID, BluetoothGattService.SERVICE_TYPE_PRIMARY)
      val mailbox = BluetoothGattCharacteristic(
        MAILBOX_UUID,
        BluetoothGattCharacteristic.PROPERTY_WRITE or
          BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE or BluetoothGattCharacteristic.PROPERTY_NOTIFY,
        BluetoothGattCharacteristic.PERMISSION_WRITE,
      )
      mailbox.addDescriptor(
        BluetoothGattDescriptor(
          CCCD_UUID,
          BluetoothGattDescriptor.PERMISSION_READ or BluetoothGattDescriptor.PERMISSION_WRITE,
        ),
      )
      service.addCharacteristic(mailbox)
      serverMailbox = mailbox
      if (!server.addService(service)) {
        server.close()
        error("Unable to publish the nearby GATT service")
      }
      gattServer = server
      activeServerCallback = callback
    }
    // The callback owns both the pending start and the active advertisement.
    check(advertiseStartPromise == null) { "Nearby advertising is starting" }
    if (advertiseCallback != null) {
      promise.resolve()
      return
    }

    val settings = AdvertiseSettings.Builder()
      .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
      .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
      .setConnectable(true)
      .build()
    val data = AdvertiseData.Builder().addServiceUuid(ParcelUuid(SERVICE_UUID)).build()
    val advertiser = bluetoothAdapter.bluetoothLeAdvertiser ?: error("BLE advertising is unavailable")
    val callback = createAdvertiseCallback()
    advertiseCallback = callback
    advertiseStartPromise = promise
    try {
      advertiser.startAdvertising(settings, data, callback)
      val timeout = Runnable {
        if (advertiseCallback !== callback || advertiseStartPromise == null) return@Runnable
        advertiseCallback = null
        finishAdvertiseStart("Android did not confirm nearby advertising.")
        advertiser.stopAdvertising(callback)
      }
      advertiseStartTimeout = timeout
      handler.postDelayed(timeout, 5_000L)
    } catch (error: Exception) {
      advertiseCallback = null
      advertiseStartPromise = null
      throw error
    }
  }

  private fun startScan(durationMs: Int, promise: Promise) {
    val bluetoothAdapter = adapter ?: error("Bluetooth is unavailable")
    check(bluetoothAdapter.isEnabled) { "Bluetooth is powered off" }
    if (durationMs <= 0 && isScanning && scanStopRunnable == null && scanStartPromise == null) {
      promise.resolve()
      return
    }
    val scanner = bluetoothAdapter.bluetoothLeScanner ?: error("BLE scanning is unavailable")
    stopScan()
    val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE_UUID)).build()
    val settings = ScanSettings.Builder()
      .setScanMode(
        if (durationMs <= 0) ScanSettings.SCAN_MODE_LOW_LATENCY
        else ScanSettings.SCAN_MODE_LOW_POWER,
      )
      .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
      .build()
    val callback = createScanCallback()
    scanner.startScan(listOf(filter), settings, callback)
    scanCallback = callback
    scanStartPromise = promise
    discoveryConnections.startScan()
    // Android reports registration failure asynchronously and has no scan-start success callback.
    val confirmation = Runnable { finishScanStart() }
    scanStartConfirmation = confirmation
    handler.postDelayed(confirmation, 1_000L)
    if (durationMs > 0) {
      val stop = Runnable {
        stopScan()
      }
      scanStopRunnable = stop
      handler.postDelayed(stop, max(1_000, durationMs).toLong())
    }
  }

  private fun finishScanStart(error: String? = null) {
    scanStartConfirmation?.let(handler::removeCallbacks)
    scanStartConfirmation = null
    val promise = scanStartPromise
    scanStartPromise = null
    if (error == null) promise?.resolve() else promise?.reject("ERR_PROXIMITY_SCAN", error, null)
  }

  private fun stopScan() {
    scanStopRunnable?.let(handler::removeCallbacks)
    scanStopRunnable = null
    val callback = scanCallback
    scanCallback = null
    finishScanStart("Nearby scanning was stopped.")
    discoveryConnections.stopScan()
    if (callback != null) adapter?.bluetoothLeScanner?.stopScan(callback)
  }

  private fun finishAdvertiseStart(error: String? = null) {
    advertiseStartTimeout?.let(handler::removeCallbacks)
    advertiseStartTimeout = null
    val promise = advertiseStartPromise
    advertiseStartPromise = null
    if (error == null) promise?.resolve() else promise?.reject("ERR_PROXIMITY_START", error, null)
  }

  private fun createAdvertiseCallback() = object : AdvertiseCallback() {
    override fun onStartSuccess(settingsInEffect: AdvertiseSettings) {
      handler.post { if (advertiseCallback === this) finishAdvertiseStart() }
    }

    override fun onStartFailure(errorCode: Int) {
      handler.post {
        if (advertiseCallback !== this) return@post
        advertiseCallback = null
        finishAdvertiseStart("BLE advertising failed ($errorCode).")
      }
    }
  }

  private fun createScanCallback() = object : ScanCallback() {
    override fun onScanFailed(errorCode: Int) {
      handler.post {
        if (scanCallback !== this) return@post
        finishScanStart("BLE scan failed ($errorCode).")
        Log.w("OutlinkNearby", "BLE scan failed ($errorCode)")
        stopScan()
      }
    }

    override fun onScanResult(callbackType: Int, result: ScanResult) {
      handler.post {
        if (scanCallback !== this || !isScanning) return@post
        finishScanStart()
        val endpoint = result.device.address
        recordSignal(endpoint, result.rssi)
        if (gatts[endpoint] != null) return@post
        // CoreBluetooth may leave its Central connection pending if Android
        // opens the opposite link first. Allow inbound discovery to win, then
        // attach our GATT client to that same link. Jitter also separates two
        // Android peers; a bounded fallback still discovers passive devices.
        discoveryConnections.enqueue(endpoint, Random.nextLong(2_500, 4_000)) {
          if (gattServer == null || gatts[endpoint] != null) {
            return@enqueue
          }
          val context = appContext.reactContext ?: return@enqueue
          try {
            gatts[endpoint] = result.device.connectGatt(
              context, false, clientCallback, android.bluetooth.BluetoothDevice.TRANSPORT_LE,
            )
          } catch (error: Exception) {
            Log.w("OutlinkNearby", "BLE discovery connection could not start", error)
          }
        }
      }
    }
  }

  private val clientCallback = object : BluetoothGattCallback() {
    override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        val endpoint = gatt.device.address
        if (newState == BluetoothProfile.STATE_CONNECTED) {
          val endpointId = "c:$endpoint"
          val generation = activateConnectionGeneration(endpointId)
          sendEvent("onConnection", mapOf("endpointId" to endpointId, "state" to "connected", "generation" to generation))
          if (!gatt.requestMtu(MAXIMUM_ATT_MTU)) gatt.discoverServices()
        } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
          mailboxes.remove(endpoint)
          mtuByEndpoint.remove(endpoint)
          signalEmittedAtByEndpoint.remove(endpoint)
          gatts.remove(endpoint)
          gatt.close()
          val endpointId = "c:$endpoint"
          val generation = connectionGenerations.remove(endpointId) ?: 0
          activeConnectionEndpoints.remove(endpointId)
          rejectWrite(endpointId, "ERR_PROXIMITY_DISCONNECTED", "The nearby peer disconnected.")
          sendEvent("onConnection", mapOf("endpointId" to endpointId, "state" to "disconnected", "generation" to generation))
        }
      }
    }

    override fun onServiceChanged(gatt: BluetoothGatt) {
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        val endpoint = gatt.device.address
        val endpointId = "c:$endpoint"
        val generation = connectionGenerations.remove(endpointId) ?: 0
        activeConnectionEndpoints.remove(endpointId)
        mailboxes.remove(endpoint)
        mtuByEndpoint.remove(endpoint)
        gatts.remove(endpoint)
        rejectWrite(endpointId, "ERR_PROXIMITY_DISCONNECTED", "The nearby peer changed its GATT service.")
        gatt.disconnect()
        gatt.close()
        sendEvent("onConnection", mapOf("endpointId" to endpointId, "state" to "disconnected", "generation" to generation))
      }
    }

    override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        mtuByEndpoint[gatt.device.address] =
          if (status == BluetoothGatt.GATT_SUCCESS) mtu else DEFAULT_ATT_MTU
        gatt.discoverServices()
      }
    }

    override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        if (status != BluetoothGatt.GATT_SUCCESS) { gatt.disconnect(); return@post }
        val service = gatt.getService(SERVICE_UUID) ?: run { gatt.disconnect(); return@post }
        val endpoint = gatt.device.address
        val mailbox = service.getCharacteristic(MAILBOX_UUID) ?: run { gatt.disconnect(); return@post }
        mailboxes[endpoint] = mailbox
        if (!subscribeToMailbox(gatt, mailbox)) gatt.disconnect()
      }
    }

    override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        if (descriptor.uuid != CCCD_UUID) return@post
        if (descriptor.characteristic.uuid == MAILBOX_UUID && status == BluetoothGatt.GATT_SUCCESS) {
          sendEvent("onPeer", mapOf("endpointId" to "c:${gatt.device.address}",
            "generation" to (connectionGenerations["c:${gatt.device.address}"] ?: 0L)))
        }
      }
    }

    @Deprecated("Deprecated in Android 13")
    override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
      val frame = characteristic.value?.copyOf() ?: return
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        if (characteristic.uuid == MAILBOX_UUID) emitMailbox("c:${gatt.device.address}", frame)
      }
    }

    override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
      val frame = value.copyOf()
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        if (characteristic.uuid == MAILBOX_UUID) emitMailbox("c:${gatt.device.address}", frame)
      }
    }

    override fun onCharacteristicWrite(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
      handler.post {
        if (gatts[gatt.device.address] !== gatt) return@post
        val endpoint = "c:${gatt.device.address}"
        if (status != BluetoothGatt.GATT_SUCCESS) {
          writeQueues.remove(endpoint)
          writePromises.remove(endpoint)?.reject("ERR_PROXIMITY_WRITE", "BLE write failed ($status).", null)
          return@post
        }
        writeNext(endpoint, gatt, characteristic)
      }
    }
  }

  private fun recordSignal(endpoint: String, rssi: Int) {
    if (rssi == 127) return
    val now = SystemClock.elapsedRealtime()
    val lastEmission = signalEmittedAtByEndpoint[endpoint]
    if (lastEmission != null && now - lastEmission < 1_000) return
    signalEmittedAtByEndpoint[endpoint] = now
    sendEvent("onSignal", mapOf("endpointId" to "c:$endpoint", "rssi" to rssi))
  }

  private fun emitMailbox(endpoint: String, value: ByteArray?) {
    val frame = value ?: return
    acceptFrame(endpoint, frame)
  }

  private fun subscribeToMailbox(
    gatt: BluetoothGatt,
    mailbox: BluetoothGattCharacteristic,
  ): Boolean {
    gatt.setCharacteristicNotification(mailbox, true)
    val descriptor = mailbox.getDescriptor(CCCD_UUID) ?: return false
    return writeDescriptor(gatt, descriptor, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
  }

  private fun writeDescriptor(
    gatt: BluetoothGatt,
    descriptor: BluetoothGattDescriptor,
    value: ByteArray,
  ): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      gatt.writeDescriptor(descriptor, value) == BluetoothGatt.GATT_SUCCESS
    } else {
      @Suppress("DEPRECATION")
      run {
        descriptor.value = value
        gatt.writeDescriptor(descriptor)
      }
    }
  }

  /** Recent Android versions reject oversized characteristic values by throwing
   * on the caller thread instead of reporting a failed GATT status. */
  private inline fun safelyStartGattOperation(operation: () -> Boolean): Boolean {
    return try {
      operation()
    } catch (_: IllegalArgumentException) {
      false
    }
  }

  private fun writeNext(endpoint: String, gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
    val queue = writeQueues[endpoint]
    val frame = queue?.removeFirstOrNull()
    if (frame == null) {
      writeQueues.remove(endpoint)
      writePromises.remove(endpoint)?.resolve()
      return
    }
    characteristic.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
    val started = safelyStartGattOperation {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        gatt.writeCharacteristic(characteristic, frame, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothGatt.GATT_SUCCESS
      } else {
        @Suppress("DEPRECATION")
        run {
          characteristic.value = frame
          gatt.writeCharacteristic(characteristic)
        }
      }
    }
    if (!started) {
      writeQueues.remove(endpoint)
      writePromises.remove(endpoint)?.reject("ERR_PROXIMITY_WRITE", "BLE write could not start.", null)
    }
  }

  private fun newServerCallback(): BluetoothGattServerCallback = object : BluetoothGattServerCallback() {
    override fun onConnectionStateChange(device: android.bluetooth.BluetoothDevice, status: Int, newState: Int) {
      handler.post {
        if (activeServerCallback !== this) return@post
        val endpoint = "p:${device.address}"
        if (newState == BluetoothProfile.STATE_CONNECTED && gatts[device.address] == null) {
          discoveryConnections.defer(device.address, 10_000)
        }
        if (newState == BluetoothProfile.STATE_DISCONNECTED) {
          val generation = connectionGenerations.remove(endpoint) ?: 0
          activeConnectionEndpoints.remove(endpoint)
          subscribedDevices.remove(endpoint)
          rejectWrite(endpoint, "ERR_PROXIMITY_DISCONNECTED", "The nearby peer disconnected.")
          sendEvent("onConnection", mapOf("endpointId" to endpoint, "state" to "disconnected", "generation" to generation))
        }
      }
    }

    override fun onMtuChanged(device: android.bluetooth.BluetoothDevice, mtu: Int) {
      handler.post {
        if (activeServerCallback !== this) return@post
        mtuByEndpoint[device.address] = mtu
      }
    }

    override fun onCharacteristicReadRequest(device: android.bluetooth.BluetoothDevice, requestId: Int, offset: Int, characteristic: BluetoothGattCharacteristic) {
      handler.post {
        if (activeServerCallback !== this) return@post
        gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_REQUEST_NOT_SUPPORTED, offset, null)
      }
    }

    override fun onCharacteristicWriteRequest(device: android.bluetooth.BluetoothDevice, requestId: Int, characteristic: BluetoothGattCharacteristic, preparedWrite: Boolean, responseNeeded: Boolean, offset: Int, value: ByteArray) {
      val frame = value.copyOf()
      handler.post {
        if (activeServerCallback !== this) return@post
        if (characteristic.uuid == MAILBOX_UUID) {
          val endpoint = "p:${device.address}"
          subscribedDevices[endpoint] = device
          if (endpoint !in activeConnectionEndpoints) {
            val generation = activateConnectionGeneration(endpoint)
            sendEvent("onConnection", mapOf("endpointId" to endpoint, "state" to "connected", "generation" to generation))
          }
          acceptFrame(endpoint, frame)
        }
        if (responseNeeded) gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
      }
    }

    override fun onDescriptorWriteRequest(device: android.bluetooth.BluetoothDevice, requestId: Int, descriptor: BluetoothGattDescriptor, preparedWrite: Boolean, responseNeeded: Boolean, offset: Int, value: ByteArray) {
      val frame = value.copyOf()
      handler.post {
        if (activeServerCallback !== this) return@post
        if (descriptor.uuid == CCCD_UUID) {
          val endpoint = "p:${device.address}"
          if (descriptor.characteristic.uuid == MAILBOX_UUID) {
            if (frame.contentEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)) {
              subscribedDevices[endpoint] = device
              val generation = activateConnectionGeneration(endpoint)
              sendEvent("onConnection", mapOf("endpointId" to endpoint, "state" to "connected", "generation" to generation))
              sendEvent("onPeer", mapOf("endpointId" to endpoint, "generation" to generation))
            } else {
              subscribedDevices.remove(endpoint)
            }
          }
          @Suppress("DEPRECATION")
          run { descriptor.value = frame }
        }
        if (responseNeeded) gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
      }
    }

    override fun onNotificationSent(device: android.bluetooth.BluetoothDevice, status: Int) {
      handler.post {
        if (activeServerCallback !== this) return@post
        val endpoint = "p:${device.address}"
        if (status != BluetoothGatt.GATT_SUCCESS) {
          writeQueues.remove(endpoint)
          writePromises.remove(endpoint)?.reject("ERR_PROXIMITY_WRITE", "BLE notification failed ($status).", null)
          return@post
        }
        indicateNext(endpoint)
      }
    }
  }

  private fun indicateNext(endpoint: String) {
    val device = subscribedDevices[endpoint]
    val characteristic = serverMailbox
    val frame = writeQueues[endpoint]?.removeFirstOrNull()
    if (device == null || characteristic == null) {
      writeQueues.remove(endpoint)
      writePromises.remove(endpoint)?.reject("ERR_PROXIMITY_OFFLINE", "The nearby peer is not connected.", null)
      return
    }
    if (frame == null) {
      writeQueues.remove(endpoint)
      writePromises.remove(endpoint)?.resolve()
      return
    }
    val started = safelyStartGattOperation {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        gattServer?.notifyCharacteristicChanged(device, characteristic, false, frame) == BluetoothGatt.GATT_SUCCESS
      } else {
        @Suppress("DEPRECATION")
        run {
          characteristic.value = frame
          gattServer?.notifyCharacteristicChanged(device, characteristic, false) == true
        }
      }
    }
    if (!started) {
      writeQueues.remove(endpoint)
      writePromises.remove(endpoint)?.reject("ERR_PROXIMITY_WRITE", "BLE indication could not start.", null)
    }
  }

  private fun acceptFrame(endpoint: String, frame: ByteArray) {
    val generation = connectionGenerations[endpoint] ?: return
    if (frame.size in 22..MAXIMUM_WIRE_BYTES) sendEvent("onMessage", mapOf("endpointId" to endpoint,
      "generation" to generation, "payload" to Base64.encodeToString(frame, Base64.NO_WRAP)))
  }

  private fun activateConnectionGeneration(endpoint: String): Long {
    if (endpoint in activeConnectionEndpoints) return connectionGenerations[endpoint] ?: 0
    activeConnectionEndpoints.add(endpoint)
    val next = ++nextConnectionGeneration
    connectionGenerations[endpoint] = next
    return next
  }

  private fun rejectWrite(endpoint: String, code: String, message: String) {
    writeQueues.remove(endpoint)
    writePromises.remove(endpoint)?.reject(code, message, null)
  }

  private fun rejectAllWrites(code: String, message: String) {
    val promises = writePromises.values.toList()
    writePromises.clear()
    writeQueues.clear()
    promises.forEach { it.reject(code, message, null) }
  }
}
