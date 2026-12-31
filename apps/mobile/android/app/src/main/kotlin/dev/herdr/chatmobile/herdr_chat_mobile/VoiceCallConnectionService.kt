package dev.herdr.chatmobile.herdr_chat_mobile

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import androidx.annotation.RequiresApi

/**
 * Self-managed Android Telecom ConnectionService for Gild voice calls.
 * Enables Bluetooth HFP (AT+CHUP), Wear OS / Galaxy Watch, Car / Android Auto,
 * and system ongoing-call hangup events to disconnect the active call cleanly.
 */
@RequiresApi(Build.VERSION_CODES.O)
class VoiceCallConnectionService : ConnectionService() {
    companion object {
        private const val ACCOUNT_ID = "gild_voice_call_self_managed"
        private const val EXTRA_SESSION_LABEL = "gild_session_label"

        @Volatile
        private var activeConnection: GildVoiceConnection? = null

        @Volatile
        private var endingFromApp: Boolean = false

        private fun accountHandle(context: Context): PhoneAccountHandle =
            PhoneAccountHandle(
                ComponentName(context.applicationContext, VoiceCallConnectionService::class.java),
                ACCOUNT_ID,
            )

        fun ensurePhoneAccount(context: Context): PhoneAccountHandle? {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
            return try {
                val tm = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager ?: return null
                val handle = accountHandle(context)
                val acct = PhoneAccount.builder(handle, "Gild Voice")
                    .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
                    .build()
                tm.registerPhoneAccount(acct)
                handle
            } catch (_: Exception) {
                null
            }
        }

        fun placeCall(context: Context, sessionLabel: String) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            if (activeConnection != null) {
                updateLabel(sessionLabel)
                return
            }
            try {
                val tm = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager ?: return
                val handle = ensurePhoneAccount(context) ?: return
                val callExtras = Bundle().apply {
                    putString(EXTRA_SESSION_LABEL, sessionLabel.ifBlank { "Gild" })
                }
                val extras = Bundle().apply {
                    putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle)
                    putBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS, callExtras)
                }
                val uri = Uri.fromParts("sip", "gild-voice", null)
                endingFromApp = false
                @Suppress("MissingPermission")
                tm.placeCall(uri, extras)
            } catch (_: Exception) {}
        }

        fun updateLabel(sessionLabel: String) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            try {
                val clean = sessionLabel.ifBlank { "Gild" }
                activeConnection?.setCallerDisplayName(clean, TelecomManager.PRESENTATION_ALLOWED)
            } catch (_: Exception) {}
        }

        fun endCallFromApp() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val conn = activeConnection ?: return
            endingFromApp = true
            activeConnection = null
            try {
                conn.setDisconnected(DisconnectCause(DisconnectCause.LOCAL))
                conn.destroy()
            } catch (_: Exception) {
            } finally {
                endingFromApp = false
            }
        }
    }

    private class GildVoiceConnection(label: String) : Connection() {
        init {
            connectionProperties = PROPERTY_SELF_MANAGED
            connectionCapabilities = CAPABILITY_MUTE
            audioModeIsVoip = true
            setCallerDisplayName(label.ifBlank { "Gild" }, TelecomManager.PRESENTATION_ALLOWED)
            setActive()
        }

        private fun handleExternalEnd(causeCode: Int, reason: String) {
            val fromApp = endingFromApp
            if (activeConnection === this) activeConnection = null
            try {
                setDisconnected(DisconnectCause(causeCode))
                destroy()
            } catch (_: Exception) {}
            if (!fromApp) {
                VoiceCallForegroundService.triggerExternalHangup(reason)
            }
        }

        override fun onDisconnect() {
            handleExternalEnd(DisconnectCause.LOCAL, "telecom_disconnect")
        }

        override fun onAbort() {
            handleExternalEnd(DisconnectCause.CANCELED, "telecom_abort")
        }

        override fun onReject() {
            handleExternalEnd(DisconnectCause.REJECTED, "telecom_reject")
        }
    }

    override fun onCreateOutgoingConnection(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest?,
    ): Connection {
        val label = request?.extras?.getString(EXTRA_SESSION_LABEL).orEmpty().ifBlank { "Gild" }
        activeConnection?.let { prev ->
            endingFromApp = true
            try {
                prev.setDisconnected(DisconnectCause(DisconnectCause.LOCAL))
                prev.destroy()
            } catch (_: Exception) {
            } finally {
                endingFromApp = false
            }
        }
        val conn = GildVoiceConnection(label)
        activeConnection = conn
        return conn
    }
}
