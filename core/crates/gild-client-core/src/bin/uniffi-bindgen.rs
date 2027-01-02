#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn main() {
    uniffi::uniffi_bindgen_main();
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn main() {}
