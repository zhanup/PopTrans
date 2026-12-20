export function resolveTextareaEnterAction(event) {
  if (!event || event.key !== "Enter") return "native"
  if (event.isComposing || event.keyCode === 229) return "native"
  if (event.ctrlKey || event.metaKey) return "newline"
  if (event.shiftKey || event.altKey) return "native"
  return "translate"
}
