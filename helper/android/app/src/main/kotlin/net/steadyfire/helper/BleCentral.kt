// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.ParcelUuid
import android.os.SystemClock
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Future

/**
 * This phone's Bluetooth: everything a Bluetooth Low Energy central does, and no
 * knowledge of what it is for.
 *
 * Each device's steps run in order, one at a time, which is also all Android
 * allows. Devices do not wait for each other. A disconnect waits for nothing.
 *
 * Runs on the worker. Android's own callbacks come on its threads and are handed
 * over; one from a connection already let go of is dropped.
 */
// The permissions are asked for before a pairing starts (MainActivity); one taken
// away while it runs throws, and the step is answered with the error.
@SuppressLint("MissingPermission")
class BleCentral(private val context: Context, private val worker: Worker) : Central {
    private val adapter: BluetoothAdapter? =
        context.getSystemService(BluetoothManager::class.java)?.adapter
    private val peers = HashMap<String, Peer>()
    private var scan: Scan? = null

    // The devices this visit's scans told the server of, the only ones it may
    // reach: never the watch or headphones this phone already knows.
    private val heard = HashSet<String>()

    override val ops = listOf(
        "scan", "stop_scan", "connect", "read", "write", "subscribe", "unsubscribe", "disconnect",
    )
    override var onEvent: (String, JSONObject) -> Unit = { _, _ -> }

    override fun run(op: String, args: JSONObject, answer: (Result<JSONObject>) -> Unit) {
        try {
            when (op) {
                "scan" -> startScan(args, answer)
                "stop_scan" -> {
                    stopScan()
                    answer(Result.success(JSONObject()))
                }
                "disconnect" -> {
                    peers[args.getString("device")]?.letGo("disconnected")
                    answer(Result.success(JSONObject()))
                }
                else -> peerOf(args.getString("device")).add(Step(op, args, answer))
            }
        } catch (e: Exception) {
            answer(Result.failure(e))
        }
    }

    override fun close() {
        try {
            stopScan()
        } catch (_: Exception) {
            // Bluetooth was switched off: there is no scan to stop.
        }
        peers.values.forEach { it.letGo("the pairing is over") }
        peers.clear()
    }

    private fun peerOf(address: String): Peer = peers.getOrPut(address) {
        if (address !in heard) throw IllegalStateException("This phone has not heard that device")
        val bluetooth = adapter ?: throw IllegalStateException("This phone has no Bluetooth")
        Peer(address, bluetooth.getRemoteDevice(address.uppercase()))
    }

    // ---- Scanning ----------------------------------------------------------

    private fun startScan(args: JSONObject, answer: (Result<JSONObject>) -> Unit) {
        // Asked again whenever a search begins; a scan already running goes on.
        if (scan != null) {
            answer(Result.success(JSONObject()))
            return
        }
        val scanner = adapter?.takeIf { it.isEnabled }?.bluetoothLeScanner
            ?: throw IllegalStateException("Bluetooth is off")
        val services = args.getJSONArray("services").let { list ->
            (0 until list.length()).map { ParcelUuid(UUID.fromString(list.getString(it))) }
        }
        // Service DATA, not a list of services: that is where a device waiting to
        // be paired says so. One byte compared with nothing is any data at all.
        val filters = services.map {
            ScanFilter.Builder().setServiceData(it, byteArrayOf(0), byteArrayOf(0)).build()
        }
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        val started = Scan(services, answer)
        scanner.startScan(filters, settings, started)
        scan = started
        // Android reports only a failure.
        worker.after(SCAN_SETTLE_MS) { started.settle(Result.success(JSONObject())) }
    }

    private fun stopScan() {
        val running = scan ?: return
        scan = null
        running.settle(Result.failure(IllegalStateException("The scan was stopped")))
        adapter?.takeIf { it.isEnabled }?.bluetoothLeScanner?.stopScan(running)
    }

    private inner class Scan(
        private val services: List<ParcelUuid>,
        private var answer: ((Result<JSONObject>) -> Unit)?,
    ) : ScanCallback() {
        private val told = HashMap<String, Pair<String, Long>>()

        fun settle(result: Result<JSONObject>) {
            answer?.invoke(result)
            answer = null
        }

        override fun onScanFailed(errorCode: Int) = worker.post {
            if (errorCode == SCAN_FAILED_ALREADY_STARTED) return@post
            if (scan === this) scan = null
            settle(Result.failure(IllegalStateException("The scan failed ($errorCode)")))
        }

        override fun onScanResult(callbackType: Int, result: ScanResult) = worker.post {
            if (scan === this) hear(result)
        }

        private fun hear(result: ScanResult) {
            val record = result.scanRecord ?: return
            val data = JSONObject()
            for (service in services) {
                val bytes = record.getServiceData(service) ?: continue
                data.put(service.uuid.toString(), encode(bytes))
            }
            if (data.length() == 0) return
            // A device announces many times a second. Told once a second, or at
            // once when what it says has changed.
            val address = result.device.address
            val now = SystemClock.elapsedRealtime()
            val said = data.toString()
            val last = told[address]
            if (last != null && last.first == said && now - last.second < TELL_MS) return
            told[address] = said to now
            heard.add(address)
            onEvent(
                "advert",
                JSONObject()
                    .put("device", address)
                    .put("name", record.deviceName ?: JSONObject.NULL)
                    .put("rssi", result.rssi)
                    .put("service_data", data),
            )
        }
    }

    // ---- Devices -----------------------------------------------------------

    private class Step(val op: String, val args: JSONObject, val answer: (Result<JSONObject>) -> Unit)

    private inner class Peer(private val address: String, private val device: BluetoothDevice) {
        private val waiting = ArrayDeque<Step>()
        private var current: Step? = null
        private var timer: Future<*>? = null
        private var gatt: BluetoothGatt? = null
        private var ready = false
        private var discovering = false
        private var mtu = DEFAULT_MTU
        private val chars = HashMap<String, BluetoothGattCharacteristic>()

        fun add(step: Step) {
            waiting.add(step)
            next()
        }

        private fun next() {
            if (current != null) return
            val step = waiting.removeFirstOrNull() ?: return
            current = step
            val limit = if (step.op == "connect") CONNECT_MS else STEP_MS
            timer = worker.after(limit) {
                if (current === step) {
                    if (step.op == "connect") drop()
                    finish(Result.failure(IllegalStateException("No answer to ${step.op}")))
                }
            }
            try {
                begin(step)
            } catch (e: Exception) {
                if (current === step) finish(Result.failure(e))
            }
        }

        private fun finish(result: Result<JSONObject>) {
            val step = current ?: return
            current = null
            timer?.cancel(false)
            step.answer(result)
            next()
        }

        private fun done(status: Int, result: JSONObject = JSONObject()) = finish(
            if (status == BluetoothGatt.GATT_SUCCESS) Result.success(result)
            else Result.failure(IllegalStateException("Bluetooth error $status")),
        )

        /** Let go of the connection and everything waiting on it, without a word to the server. */
        fun letGo(why: String) {
            drop()
            val error = Result.failure<JSONObject>(IllegalStateException(why))
            val stopped = listOfNotNull(current) + waiting
            current = null
            timer?.cancel(false)
            waiting.clear()
            stopped.forEach { it.answer(error) }
        }

        /** Disconnect, and close once Android says it has, or soon after. */
        private fun drop() {
            val held = gatt ?: return
            gatt = null
            ready = false
            discovering = false
            chars.clear()
            try {
                held.disconnect()
            } catch (_: Exception) {
                // The permission was taken away, or Bluetooth is off.
            }
            if (worker.after(CLOSE_MS) { shut(held) } == null) shut(held)
        }

        private fun shut(held: BluetoothGatt) {
            try {
                held.close()
            } catch (_: Exception) {
                // As above.
            }
        }

        private fun begin(step: Step) {
            when (step.op) {
                "connect" -> {
                    drop()
                    mtu = DEFAULT_MTU
                    gatt = device.connectGatt(context, false, Callback(), BluetoothDevice.TRANSPORT_LE)
                        ?: throw IllegalStateException("Bluetooth is off")
                }
                "read" -> require(live().readCharacteristic(char(step)), step)
                "write" -> write(char(step), step)
                "subscribe" -> subscription(char(step), true, step)
                "unsubscribe" -> subscription(char(step), false, step)
            }
        }

        private fun live(): BluetoothGatt =
            gatt?.takeIf { ready } ?: throw IllegalStateException("Not connected")

        private fun char(step: Step): BluetoothGattCharacteristic {
            live()
            val uuid = step.args.getString("characteristic").lowercase()
            return chars[uuid] ?: throw IllegalStateException("Not connected to $uuid")
        }

        private fun require(taken: Boolean, step: Step) {
            if (!taken) throw IllegalStateException("Bluetooth did not take the ${step.op}")
        }

        private fun write(char: BluetoothGattCharacteristic, step: Step) {
            val data = Base64.decode(step.args.getString("data"), Base64.DEFAULT)
            val type = if (step.args.optBoolean("with_response", true)) {
                BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
            } else {
                BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                require(live().writeCharacteristic(char, data, type) == BluetoothStatusCodes.SUCCESS, step)
            } else {
                @Suppress("DEPRECATION")
                require(
                    live().let {
                        char.writeType = type
                        char.value = data
                        it.writeCharacteristic(char)
                    },
                    step,
                )
            }
        }

        private fun subscription(char: BluetoothGattCharacteristic, on: Boolean, step: Step) {
            val held = live()
            require(held.setCharacteristicNotification(char, on), step)
            val descriptor = char.getDescriptor(CLIENT_CONFIG)
                ?: throw IllegalStateException("It cannot be subscribed to")
            val indicates = char.properties and BluetoothGattCharacteristic.PROPERTY_INDICATE != 0
            val value = when {
                !on -> BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE
                indicates -> BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
                else -> BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                require(held.writeDescriptor(descriptor, value) == BluetoothStatusCodes.SUCCESS, step)
            } else {
                @Suppress("DEPRECATION")
                require(
                    run {
                        descriptor.value = value
                        held.writeDescriptor(descriptor)
                    },
                    step,
                )
            }
        }

        // ---- What Android reports, on the worker ----------------------------

        private fun connected() {
            val held = gatt ?: return
            held.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
            val wanted = current?.takeIf { it.op == "connect" }?.args?.optInt("mtu", 0) ?: 0
            if (wanted > DEFAULT_MTU && held.requestMtu(wanted)) {
                // A device that never answers is taken at the smallest size.
                worker.after(MTU_MS) { if (gatt === held) discover() }
            } else {
                discover()
            }
        }

        private fun discover() {
            if (discovering) return
            discovering = true
            if (gatt?.discoverServices() != true) failed("Bluetooth could not list what the device offers")
        }

        private fun discovered(status: Int) {
            if (ready) return
            val step = current?.takeIf { it.op == "connect" } ?: return
            if (status != BluetoothGatt.GATT_SUCCESS) {
                failed("Bluetooth error $status")
                return
            }
            val service = gatt?.getService(UUID.fromString(step.args.getString("service")))
            if (service == null) {
                failed("The device has no such service")
                return
            }
            val wanted = step.args.getJSONArray("characteristics")
            val found = JSONArray()
            for (i in 0 until wanted.length()) {
                val uuid = wanted.getString(i).lowercase()
                val char = service.getCharacteristic(UUID.fromString(uuid)) ?: continue
                chars[uuid] = char
                found.put(uuid)
            }
            ready = true
            finish(Result.success(JSONObject().put("found", found).put("mtu", mtu)))
        }

        /** The connect under way has failed. */
        private fun failed(why: String) {
            drop()
            finish(Result.failure(IllegalStateException(why)))
        }

        private fun disconnected(status: Int) {
            val wasReady = ready
            gatt = null
            ready = false
            discovering = false
            chars.clear()
            if (wasReady) onEvent("disconnected", JSONObject().put("device", address))
            finish(Result.failure(IllegalStateException("The device disconnected ($status)")))
        }

        private inner class Callback : BluetoothGattCallback() {
            private fun on(from: BluetoothGatt, work: () -> Unit) = worker.post {
                if (gatt !== from) return@post
                try {
                    work()
                } catch (e: Exception) {
                    if (ready) finish(Result.failure(e)) else failed(e.message ?: "Bluetooth failed")
                }
            }

            override fun onConnectionStateChange(from: BluetoothGatt, status: Int, state: Int) {
                if (state == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    on(from) { connected() }
                } else if (state == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                    on(from) { disconnected(status) }
                    shut(from)
                }
            }

            override fun onMtuChanged(from: BluetoothGatt, size: Int, status: Int) = on(from) {
                if (status == BluetoothGatt.GATT_SUCCESS) mtu = size
                discover()
            }

            override fun onServicesDiscovered(from: BluetoothGatt, status: Int) = on(from) { discovered(status) }

            override fun onCharacteristicWrite(
                from: BluetoothGatt, char: BluetoothGattCharacteristic, status: Int,
            ) = on(from) { if (current?.op == "write") done(status) }

            override fun onDescriptorWrite(
                from: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int,
            ) = on(from) { if (current?.op == "subscribe" || current?.op == "unsubscribe") done(status) }

            private fun wasRead(from: BluetoothGatt, value: ByteArray, status: Int) = on(from) {
                if (current?.op == "read") done(status, JSONObject().put("data", encode(value)))
            }

            private fun sent(from: BluetoothGatt, char: BluetoothGattCharacteristic, value: ByteArray) = on(from) {
                onEvent(
                    "value",
                    JSONObject()
                        .put("device", address)
                        .put("characteristic", char.uuid.toString())
                        .put("data", encode(value)),
                )
            }

            // Android 13 and newer.
            override fun onCharacteristicRead(
                from: BluetoothGatt, char: BluetoothGattCharacteristic, value: ByteArray, status: Int,
            ) = wasRead(from, value.copyOf(), status)

            override fun onCharacteristicChanged(
                from: BluetoothGatt, char: BluetoothGattCharacteristic, value: ByteArray,
            ) = sent(from, char, value.copyOf())

            // Android 12 and older, whose value may change once this returns.
            @Deprecated("Android 12 and older")
            @Suppress("DEPRECATION")
            override fun onCharacteristicRead(
                from: BluetoothGatt, char: BluetoothGattCharacteristic, status: Int,
            ) = wasRead(from, char.value?.copyOf() ?: ByteArray(0), status)

            @Deprecated("Android 12 and older")
            @Suppress("DEPRECATION")
            override fun onCharacteristicChanged(from: BluetoothGatt, char: BluetoothGattCharacteristic) =
                sent(from, char, char.value?.copyOf() ?: ByteArray(0))
        }
    }

    private companion object {
        const val DEFAULT_MTU = 23

        // Each a little under the server's own limit for the same step, so the
        // server hears what went wrong rather than nothing.
        const val CONNECT_MS = 28_000L
        const val STEP_MS = 14_000L
        const val MTU_MS = 5_000L
        const val CLOSE_MS = 1_000L
        const val SCAN_SETTLE_MS = 500L
        const val TELL_MS = 1_000L
        val CLIENT_CONFIG: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

        fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
    }
}
