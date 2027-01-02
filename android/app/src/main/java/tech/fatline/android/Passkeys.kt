package tech.fatline.android

import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import java.security.MessageDigest
import java.util.Base64
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import tech.fatline.core.Access
import tech.fatline.core.Account

internal suspend fun passkey(activity: Activity, access: Access, name: String?): Account {
    if (Build.VERSION.SDK_INT < 34) error("Native passkeys require Android 14")
    require(access.network.host == BuildConfig.PASSKEY_HOST)
    // A server-provided origin cannot authorize the app. Derive it from this installed package.
    val origin = withContext(Dispatchers.IO) {
        val flags = PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong())
        val info = activity.packageManager.getPackageInfo(activity.packageName, flags)
        val certificate = requireNotNull(info.signingInfo).apkContentsSigners.single().toByteArray()
        val hash = MessageDigest.getInstance("SHA-256").digest(certificate)
        "android:apk-key-hash:" + Base64.getUrlEncoder().withoutPadding().encodeToString(hash)
    }
    val manager = CredentialManager.create(activity)
    val options = withContext(Dispatchers.IO) { access.options(name) }
    val answer = if (name == null) {
        val request = GetCredentialRequest(listOf(GetPublicKeyCredentialOption(options)))
        (manager.getCredential(activity, request).credential as PublicKeyCredential).authenticationResponseJson
    } else {
        val response = manager.createCredential(activity, CreatePublicKeyCredentialRequest(options))
        (response as CreatePublicKeyCredentialResponse).registrationResponseJson
    }
    return withContext(Dispatchers.IO) { access.finishCredential(answer, origin) }
}
