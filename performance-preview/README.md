# Local performance preview

This experimental Buzz plugin measures the time from a sidebar channel selection to the first visible message rows. It keeps the latest 50 samples in memory on this device.

## Requirements

Use a Buzz development build that exposes the `clientPerformance` plugin service. The reviewed performance spike build provides it. Current standard Buzz builds lack this service.

## Try it

1. In Buzz, open **Settings → Plugins → Manage plugins → Add → Browse** and select this folder.
2. Open **Local performance preview**. Collection starts off each time the plugin activates.
3. Choose **Enable local collection**.
4. In **Messages**, click or keyboard-select a different populated channel in the sidebar. Wait for its message rows, then return to the preview.
5. Choose **Stop and clear** to stop collection and discard the samples. Disabling the plugin also clears them. Closing the preview page leaves collection running.

## Sample contents

Each sample contains a schema version, a fixed operation name, a rounded duration in milliseconds, and the outcome `ok`. The plugin requests no host permissions. It sends no data over the network and saves nothing to disk.

Route-only opens, search, Activity, links, notifications, and Back/Forward fall outside the measurement. Empty or failed opens produce no sample.
