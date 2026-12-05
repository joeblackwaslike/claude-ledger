release_bundle_id="com.joeblackwaslike.ClaudeLedger"

write_bundle_plists() {
  local root="$1" contents="$2" mode="$3" id="$release_bundle_id" name="Claude Ledger"
  if [[ "$mode" != release ]]; then
    id="$release_bundle_id.dev"
    name="Claude Ledger Dev"
  fi
  local agents="$contents/Library/LaunchAgents"
  local agent="$agents/$id.service.plist"
  mkdir -p "$agents"
  cp "$root/src/app/Info.plist" "$contents/Info.plist"
  plutil -replace CFBundleIdentifier -string "$id" "$contents/Info.plist"
  plutil -replace CFBundleName -string "$name" "$contents/Info.plist"
  cp "$root/src/app/LaunchAgents/$release_bundle_id.service.plist" "$agent"
  plutil -replace Label -string "$id.service" "$agent"
}
