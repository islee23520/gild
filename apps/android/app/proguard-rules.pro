# Keep JNA and UniFFI binding classes intact if R8 is enabled for release builds.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class uniffi.gild_client_core.** { *; }
