## Firebase iOS Config

The app expects a local Firebase config file at:

`ios-app/HazardDetection/HazardDetection/GoogleService-Info.plist`

Do not commit that file, or `Config.xcconfig`.

To set up locally:

1. Open the Firebase console for the iOS app.
2. Download `GoogleService-Info.plist`.
3. Place it at the path above.
   Alternatively, copy `GoogleService-Info.plist.example` in the same folder and fill in your values.
4. Copy `Config.xcconfig.example` to `Config.xcconfig` in the same folder and fill in Cloudinary / Mapbox values.

These files are gitignored. GitHub secret scanning may flag the API key in a real plist if it is committed. Restrict the iOS key to the app's bundle ID in Google Cloud Console.
