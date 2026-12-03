# Example Expo App (Expo SDK >= 52 Dev Build)

Minimal Expo Dev Build harness referencing the `react-native-media-pipeline` Expo Config Plugin in `app.json`.

> Note: `react-native-media-pipeline` includes native TurboModule code and requires an Expo Dev Build (`expo prebuild`), not Expo Go.

## Running Locally

1. Install Expo SDK >= 52 dependencies in this app (`expo`, `react`, `react-native`).
2. Run `npx expo prebuild --clean` to apply the `react-native-media-pipeline` config plugin.
3. Run `npx expo run:ios` or `npx expo run:android`.
