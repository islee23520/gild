package dev.herdr.chatmobile.herdr_chat_mobile

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class VoiceCallRealDeviceTest {
    private fun waitUntil(timeoutMs: Long = 5000L, predicate: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (predicate()) return true
            Thread.sleep(100L)
        }
        return predicate()
    }

    @Test
    fun ongoingCallNotificationVisibleInBackgroundAndEndsOnExternalHangup() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        val hangupReason = AtomicReference<String?>(null)
        val hangupLatch = CountDownLatch(1)
        val prevCallback = VoiceCallForegroundService.onHangupRequested
        VoiceCallForegroundService.onHangupRequested = { reason ->
            hangupReason.set(reason)
            hangupLatch.countDown()
        }

        try {
            // 1. Start ongoing call foreground service while app is NOT focused (background/lockscreen)
            VoiceCallForegroundService.start(ctx, "gild-live-session")
            val posted = waitUntil(5000L) {
                nm.activeNotifications.any { it.id == VoiceCallForegroundService.NOTIF_ID }
            }
            assertTrue("Expected ongoing voice call notification in background", posted)

            // 2. Verify channel uses IMPORTANCE_DEFAULT (visible in status bar + lock screen, silent)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = nm.getNotificationChannel(VoiceCallForegroundService.CHANNEL_ID)
                assertNotNull("Expected v2 ongoing call channel", ch)
                assertEquals(NotificationManager.IMPORTANCE_DEFAULT, ch!!.importance)
                assertNull("Ongoing call channel must stay silent", ch.sound)
                // Android returns LOCKSCREEN_VISIBILITY_NO_OVERRIDE (-1000) until user overrides channel visibility.
                assertTrue(
                    "Unexpected channel lockscreenVisibility=${ch.lockscreenVisibility}",
                    ch.lockscreenVisibility == Notification.VISIBILITY_PUBLIC || ch.lockscreenVisibility == -1000,
                )
            }

            // 3. Verify notification flags: ongoing, CATEGORY_CALL, VISIBILITY_PUBLIC, chronometer, CallStyle on API 31+
            val sbn = nm.activeNotifications.first { it.id == VoiceCallForegroundService.NOTIF_ID }
            val notif = sbn.notification
            assertTrue((notif.flags and Notification.FLAG_ONGOING_EVENT) != 0)
            assertEquals(Notification.CATEGORY_CALL, notif.category)
            assertEquals(Notification.VISIBILITY_PUBLIC, notif.visibility)
            assertTrue(notif.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER, false))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val tpl = notif.extras.getString(Notification.EXTRA_TEMPLATE) ?: ""
                assertEquals("android.app.Notification\$CallStyle", tpl)
            }

            // 4. Verify Telecom self-managed PhoneAccount registration works on API 26+
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val handle = VoiceCallConnectionService.ensurePhoneAccount(ctx)
                assertNotNull("Expected self-managed Telecom PhoneAccountHandle", handle)
            }

            // 5. Simulate Bluetooth / external hangup -> must notify callback & clear notification
            VoiceCallForegroundService.triggerExternalHangup("bluetooth_media_button")
            assertTrue("Expected external hangup callback to fire", hangupLatch.await(3, TimeUnit.SECONDS))
            assertEquals("bluetooth_media_button", hangupReason.get())

            val cleared = waitUntil(5000L) {
                nm.activeNotifications.none { it.id == VoiceCallForegroundService.NOTIF_ID }
            }
            assertTrue("Expected ongoing notification to clear after external hangup", cleared)

            // 6. Verify notification Hangup PendingIntent action also triggers callback & tears down
            val notifLatch = CountDownLatch(1)
            hangupReason.set(null)
            VoiceCallForegroundService.onHangupRequested = { reason ->
                hangupReason.set(reason)
                notifLatch.countDown()
            }
            VoiceCallForegroundService.start(ctx, "gild-live-session-2")
            assertTrue(waitUntil(5000L) {
                nm.activeNotifications.any { it.id == VoiceCallForegroundService.NOTIF_ID }
            })
            ctx.startService(Intent(ctx, VoiceCallForegroundService::class.java).apply {
                action = VoiceCallForegroundService.ACTION_HANGUP
            })
            assertTrue(notifLatch.await(3, TimeUnit.SECONDS))
            assertEquals("notification_hangup", hangupReason.get())
            assertTrue(waitUntil(5000L) {
                nm.activeNotifications.none { it.id == VoiceCallForegroundService.NOTIF_ID }
            })
            assertFalse(nm.activeNotifications.any { it.id == VoiceCallForegroundService.NOTIF_ID })
        } finally {
            VoiceCallForegroundService.onHangupRequested = prevCallback
            VoiceCallForegroundService.stop(ctx)
        }
    }
}
