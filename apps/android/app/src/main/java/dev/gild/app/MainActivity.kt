package dev.gild.app

import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.fragment.app.FragmentActivity
import dev.gild.app.data.AndroidBiometricAuthenticator
import dev.gild.app.data.AndroidSettingsStore
import dev.gild.app.data.UniFFiGildClientFactory
import dev.gild.app.ui.GildApp
import dev.gild.app.ui.GildViewModel
import dev.gild.app.ui.theme.GildTheme
import java.io.File

class MainActivity : FragmentActivity() {

    private val viewModel: GildViewModel by viewModels {
        val registryPath = File(applicationContext.filesDir, "gild-e2ee-registry.json").absolutePath
        GildViewModel.factory(
            settingsStore = AndroidSettingsStore(applicationContext),
            clientFactory = UniFFiGildClientFactory(registryPath),
        )
    }

    private val biometricAuthenticator: AndroidBiometricAuthenticator by lazy {
        AndroidBiometricAuthenticator(this)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            GildTheme {
                GildApp(
                    viewModel = viewModel,
                    biometricAuthenticator = biometricAuthenticator,
                )
            }
        }
    }
}
