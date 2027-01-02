plugins { kotlin("jvm") }
kotlin { jvmToolchain(17) }

dependencies {
    implementation("org.bouncycastle:bcprov-jdk18on:1.87")
    // Android supplies org.json at runtime.
    compileOnly("org.json:json:20250517")
    testImplementation("org.json:json:20250517")
    testImplementation(kotlin("test-junit"))
}

tasks.test {
    environment("WRANGLER_SEND_METRICS", "false")
    inputs.file("../../network/test/pq-vectors.json")
    inputs.file("../../network/test/push-vectors.json")
    inputs.file("../../network/test/poll-vectors.json")
    inputs.file("../../network/test/picture-vectors.json")
    inputs.files(fileTree("../../network/src"), fileTree("../../network/web/src/lib"), fileTree("fixtures"))
}
