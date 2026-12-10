export function formatDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return ''
  if (ms < 59_950) {
    return `${(ms / 1000).toFixed(1)}s`
  }

  const totalSec = Math.round(ms / 1000)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60

  if (hours > 0) {
    if (minutes === 0 && seconds === 0) return `${hours}h`
    if (seconds === 0) return `${hours}h ${minutes}m`
    return `${hours}h ${minutes}m ${seconds}s`
  }

  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}
