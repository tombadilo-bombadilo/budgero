package app.budgero.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Keeps one secret (the master password) behind the fingerprint sensor.
 *
 * The secret is encrypted with an AES key that lives in the Android Keystore
 * and that the system only releases after a successful biometric check
 * (class 3, "strong"). Only the ciphertext is stored in the app's private
 * preferences. Enrolling a new fingerprint invalidates the key, and the stored
 * copy is then removed.
 */
@CapacitorPlugin(name = "BiometricVault")
public class BiometricVaultPlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "budgero_master_password_v1";
    private static final String PREFS = "budgero_biometric_vault";
    private static final String PREF_DATA = "data";
    private static final String PREF_IV = "iv";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";

    @PluginMethod
    public void isAvailable(PluginCall call) {
        int status = BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        JSObject result = new JSObject();
        result.put("available", status == BiometricManager.BIOMETRIC_SUCCESS);
        result.put("enrolled", status != BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED);
        call.resolve(result);
    }

    @PluginMethod
    public void hasSecret(PluginCall call) {
        JSObject result = new JSObject();
        result.put("stored", prefs().contains(PREF_DATA));
        call.resolve(result);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        wipe();
        call.resolve();
    }

    /** Asks for a fingerprint, then stores `secret` encrypted. */
    @PluginMethod
    public void store(PluginCall call) {
        String secret = call.getString("secret", "");
        if (secret == null || secret.isEmpty()) {
            call.reject("Nothing to store", "FAILED");
            return;
        }
        Cipher cipher;
        try {
            wipe();
            cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, createKey());
        } catch (Exception e) {
            wipe();
            call.reject("Could not prepare the fingerprint key", "FAILED", e);
            return;
        }
        authenticate(call, cipher, (unlocked) -> {
            byte[] data = unlocked.doFinal(secret.getBytes(StandardCharsets.UTF_8));
            prefs()
                .edit()
                .putString(PREF_DATA, Base64.encodeToString(data, Base64.NO_WRAP))
                .putString(PREF_IV, Base64.encodeToString(unlocked.getIV(), Base64.NO_WRAP))
                .apply();
            call.resolve();
        });
    }

    /** Asks for a fingerprint, then returns the stored secret. */
    @PluginMethod
    public void unlock(PluginCall call) {
        String data = prefs().getString(PREF_DATA, null);
        String iv = prefs().getString(PREF_IV, null);
        if (data == null || iv == null) {
            call.reject("No secret stored", "NOT_STORED");
            return;
        }
        Cipher cipher;
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
            keyStore.load(null);
            SecretKey key = (SecretKey) keyStore.getKey(keyAlias(), null);
            if (key == null) {
                // E.g. the preferences came back from a backup without the key.
                wipe();
                call.reject("The fingerprint key is gone", "INVALIDATED");
                return;
            }
            cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
        } catch (KeyPermanentlyInvalidatedException e) {
            wipe();
            call.reject("Fingerprints changed on this device", "INVALIDATED");
            return;
        } catch (Exception e) {
            wipe();
            call.reject("Could not read the fingerprint key", "INVALIDATED", e);
            return;
        }
        authenticate(call, cipher, (unlocked) -> {
            byte[] plain = unlocked.doFinal(Base64.decode(data, Base64.NO_WRAP));
            JSObject result = new JSObject();
            result.put("secret", new String(plain, StandardCharsets.UTF_8));
            call.resolve(result);
        });
    }

    private interface CipherUse {
        void run(Cipher cipher) throws Exception;
    }

    private void authenticate(PluginCall call, Cipher cipher, CipherUse use) {
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(call.getString("title", "Unlock Budgero"))
            .setSubtitle(call.getString("subtitle", ""))
            .setNegativeButtonText(call.getString("cancel", "Cancel"))
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .build();

        getActivity().runOnUiThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt(
                getActivity(),
                ContextCompat.getMainExecutor(getContext()),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                        BiometricPrompt.CryptoObject crypto = result.getCryptoObject();
                        if (crypto == null || crypto.getCipher() == null) {
                            call.reject("No cipher after the fingerprint check", "FAILED");
                            return;
                        }
                        try {
                            use.run(crypto.getCipher());
                        } catch (Exception e) {
                            call.reject("Could not use the fingerprint key", "FAILED", e);
                        }
                    }

                    @Override
                    public void onAuthenticationError(int code, @NonNull CharSequence message) {
                        if (
                            code == BiometricPrompt.ERROR_USER_CANCELED ||
                            code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                            code == BiometricPrompt.ERROR_CANCELED
                        ) {
                            call.reject(message.toString(), "CANCELED");
                        } else if (code == BiometricPrompt.ERROR_LOCKOUT || code == BiometricPrompt.ERROR_LOCKOUT_PERMANENT) {
                            call.reject(message.toString(), "LOCKOUT");
                        } else {
                            call.reject(message.toString(), "FAILED");
                        }
                    }
                }
            );
            prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
        });
    }

    private SecretKey createKey() throws Exception {
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(
            keyAlias(),
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // A fingerprint is needed for every single use of the key.
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(spec.build());
        return generator.generateKey();
    }

    private void wipe() {
        prefs().edit().clear().apply();
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
            keyStore.load(null);
            keyStore.deleteEntry(keyAlias());
        } catch (Exception ignored) {
            // Nothing to delete.
        }
    }

    // One vault per server (Budgero Cloud, each self-hosted server): a page
    // from one server must never get the password stored for another.
    private String keyAlias() {
        return KEY_ALIAS + ServerStore.storageSuffix(getContext());
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS + ServerStore.storageSuffix(getContext()), Context.MODE_PRIVATE);
    }
}
