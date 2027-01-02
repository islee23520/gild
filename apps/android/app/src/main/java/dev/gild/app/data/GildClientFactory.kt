package dev.gild.app.data

import uniffi.gild_client_core.GildClient
import uniffi.gild_client_core.GildClientInterface

fun interface GildClientFactory {
    fun create(baseUrl: String, bearerToken: String?): GildClientInterface
}

class UniFFiGildClientFactory(
    private val registryPath: String,
) : GildClientFactory {
    init {
        require(registryPath.isNotBlank()) { "registryPath must not be blank" }
    }

    override fun create(baseUrl: String, bearerToken: String?): GildClientInterface {
        val normalizedToken = bearerToken?.trim()?.takeIf { it.isNotEmpty() }
        return GildClient.newWithStorage(baseUrl, normalizedToken, registryPath)
    }
}
