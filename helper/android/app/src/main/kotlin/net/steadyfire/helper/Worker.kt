// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * The one thread everything in a pairing runs on: the socket's messages and
 * Bluetooth's answers are both handed to it, so neither needs a lock.
 */
class Worker {
    private val executor = ScheduledThreadPoolExecutor(1).apply {
        executeExistingDelayedTasksAfterShutdownPolicy = false
        removeOnCancelPolicy = true
    }

    fun post(work: () -> Unit) {
        try {
            executor.execute(work)
        } catch (_: RejectedExecutionException) {
            // The pairing is over: nothing is left to do it for.
        }
    }

    fun after(ms: Long, work: () -> Unit): Future<*>? = try {
        executor.schedule(Runnable { work() }, ms, TimeUnit.MILLISECONDS)
    } catch (_: RejectedExecutionException) {
        null
    }

    /** What is already posted still runs; what is waiting on a delay does not. */
    fun end() {
        executor.shutdown()
    }
}
