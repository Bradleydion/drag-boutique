import Constants from 'expo-constants';

// Version label read from the installed app binary, e.g. "1.2.1 (build 15)".
// nativeAppVersion / nativeBuildVersion come from the store build itself, so they
// show exactly what's on the phone (the build number is set by EAS autoIncrement).
// In Expo Go / dev they can be null, so fall back to the version in app.json.
export function appVersionLabel(): string {
  const version = Constants.nativeAppVersion ?? Constants.expoConfig?.version ?? '?';
  const build = Constants.nativeBuildVersion;
  return build ? `${version} (build ${build})` : version;
}
