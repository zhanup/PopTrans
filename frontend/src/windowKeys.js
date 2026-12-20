export function resolveGlobalEscapeAction({
  settingsDialogOpen = false,
  startupVisible = false,
  resultVisible = false,
  filePickerPending = false,
} = {}) {
  if (settingsDialogOpen || filePickerPending) return "ignore"
  if (startupVisible) return "dismiss-startup"
  if (resultVisible) return "close-result"
  return "ignore"
}
