# Fixing Google credentials

**Discover** fails with "No Application Default Credentials found" or a token error, or every model suddenly reports permission denied. The plugin and both harnesses use Application Default Credentials (ADC) on the machine the Paseo daemon runs on, not on the device you are looking at.

## Ground rules

1. **Run these on the daemon machine.** Credentials on a laptop that only connects to a remote daemon do not count.
2. **ADC is not your gcloud CLI login.** `gcloud auth login` signs in the CLI; the plugin needs `gcloud auth application-default login`, which writes a separate file.

## Steps

1. Check whether an ADC token can be made at all. This prints only whether it worked, not the token:

   ```bash
   gcloud auth application-default print-access-token >/dev/null && echo "ADC works"
   ```

2. If that fails, or prints a reauthentication message, sign in again. It opens a browser for the Google account that has access to the project:

   ```bash
   gcloud auth application-default login
   ```

3. Choose **Discover** again in **Vertex AI**. The plugin keeps a token in memory: one made from the credentials file until shortly before it expires, one from gcloud for five minutes. Any token Google rejects with a 401 is dropped at once, so a fresh sign-in is normally picked up by the next Discover. Reloading the plugin drops the token immediately:

   ```bash
   paseo plugin reload vertex-ai
   ```

## Background

The plugin reads the ADC file itself: `$GOOGLE_APPLICATION_CREDENTIALS` if set, else `~/.config/gcloud/application_default_credentials.json`. It turns `authorized_user` and `service_account` files into tokens without gcloud. For any other credential type it asks `gcloud auth application-default print-access-token`. The **Discover models** card shows which credentials were used.

Claude Code's Vertex mode and OpenCode's Vertex providers read the same ADC file, so a model that Discover can call is callable from the agents too.

## Verify

The **Discover models** card says "Signed in with ..." and lists callable models.
