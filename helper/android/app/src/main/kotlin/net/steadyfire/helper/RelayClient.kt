// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** The phone's Bluetooth, as the steps a server may ask for. Called on the worker. */
interface Central {
    val ops: List<String>

    /** Carry out one step and answer it once, on the worker. */
    fun run(op: String, args: JSONObject, answer: (Result<JSONObject>) -> Unit)

    /** What devices do of their own accord goes here: (event, data). */
    var onEvent: (String, JSONObject) -> Unit

    /** Let go of everything. */
    fun close()
}

/**
 * The server's side of one visit: joins with the pass, carries out the steps
 * it sends, draws the screen it sends, and reports what happens.
 *
 * It knows nothing about what the steps are for, or the screen
 * (design/Bluetooth_Helper_Design.md section 2). A step it does not know is
 * answered with an error, and a field it does not know is ignored, so an old
 * helper keeps working with a newer server.
 */
class RelayClient(
    private val link: Link,
    private val version: String,
    private val central: Central,
    private val worker: Worker,
    private val onStatus: (Status) -> Unit,
) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(CONNECT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .pingInterval(PING_SECONDS, TimeUnit.SECONDS)
        .build()
    private var socket: WebSocket? = null
    private var sent = 0
    private var joinId = 0
    private var joined = false
    private var over = false
    private var relayId: String? = null
    private var events = 0
    private var drawn = Status(Status.Kind.SCREEN)

    fun start() = worker.post {
        onStatus(Status(Status.Kind.CONNECTING, busy = true))
        central.onEvent = { event, data -> report(event, data) }
        socket = http.newWebSocket(Request.Builder().url(link.socket).build(), Listener())
        worker.after(JOIN_MS) { if (!joined) end(Status(Status.Kind.UNREACHABLE, over = true)) }
    }

    /** What the person did on the server's screen. */
    fun tell(event: String, data: JSONObject) = worker.post { report(event, data) }

    /** The person stopped it here. */
    fun cancel() = worker.post { end(Status(Status.Kind.CANCELLED, over = true)) }

    private fun end(status: Status) {
        if (over) return
        over = true
        central.close()
        socket?.close(NORMAL, null)
        // Nothing more is wanted from it, and a close the server never answers
        // would hold the connection for a minute.
        worker.after(CLOSE_MS) {
            socket?.cancel()
            worker.end()
        }
        http.dispatcher.executorService.shutdown()
        onStatus(status)
    }

    private fun send(command: String, params: JSONObject): Int {
        val id = ++sent
        socket?.send(JSONObject().put("id", id).put("command", command).put("params", params).toString())
        return id
    }

    private fun report(event: String, data: JSONObject) {
        val id = relayId ?: return
        if (over) return
        send(
            "bluetooth.relayEvent",
            JSONObject().put("id", id).put("n", ++events).put("event", event).put("data", data),
        )
    }

    private fun receive(text: String) {
        if (over) return
        val message = try {
            JSONObject(text)
        } catch (_: JSONException) {
            return
        }
        val relay = message.optJSONObject("relay")
        if (relay != null) {
            onStep(relay)
        } else if (joinId != 0 && message.optInt("id") == joinId && !message.isNull("success")) {
            if (message.optBoolean("success")) joined = true else onRefused(message.optJSONObject("error"))
        }
    }

    private fun onRefused(error: JSONObject?) {
        val kind = when (error?.optString("code")) {
            "HELPER_PASS_INVALID" -> Status.Kind.EXPIRED
            "HELPER_TOO_OLD" -> Status.Kind.TOO_OLD
            else -> Status.Kind.REFUSED
        }
        val said = if (kind == Status.Kind.EXPIRED) "" else error?.optString("message").orEmpty()
        end(Status(kind, text = said, over = true))
    }

    private fun onStep(relay: JSONObject) {
        // A step is proof of the join, whichever arrives first.
        joined = true
        val id = relay.optString("id")
        val seq = relay.optInt("seq")
        val op = relay.optString("op")
        val args = relay.optJSONObject("args") ?: JSONObject()
        relayId = id
        when (op) {
            "close" -> end(drawn.copy(over = true))
            "screen" -> {
                drawn = Status(Status.Kind.SCREEN, screen = Screen(args))
                onStatus(drawn)
                answer(id, seq, Result.success(JSONObject()))
            }
            in central.ops -> central.run(op, args) { result -> answer(id, seq, result) }
            else -> answer(id, seq, Result.failure(IllegalArgumentException("Unknown step: $op")))
        }
    }

    private fun answer(id: String, seq: Int, result: Result<JSONObject>) {
        if (over) return
        val params = JSONObject().put("id", id).put("seq", seq).put("ok", result.isSuccess)
        result.fold(
            { params.put("result", it) },
            { params.put("error", it.message ?: it.javaClass.simpleName) },
        )
        send("bluetooth.relayAnswer", params)
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = worker.post {
            if (over) return@post
            joinId = send(
                "bluetooth.helperJoin",
                JSONObject()
                    .put("pass", link.pass)
                    .put("protocol", PROTOCOL)
                    .put("version", version)
                    .put("ops", JSONArray(listOf("screen", "close") + central.ops)),
            )
        }

        override fun onMessage(webSocket: WebSocket, text: String) = worker.post { receive(text) }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(NORMAL, null)
            gone()
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = gone()

        private fun gone() = worker.post {
            end(Status(if (joined) Status.Kind.LOST else Status.Kind.UNREACHABLE, over = true))
        }
    }

    private companion object {
        const val PROTOCOL = 2
        const val CONNECT_SECONDS = 10L
        const val PING_SECONDS = 15L
        const val JOIN_MS = 15_000L
        const val CLOSE_MS = 2_000L
        const val NORMAL = 1000
    }
}
