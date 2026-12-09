import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Binding, PublishedConfig } from '../types'

/**
 * The configuration as last published, fetched once per publish. `null` while loading, when the repository
 * was never published, or when it was published before the Tower kept the configuration.
 */
export function usePublishedConfig(binding: Binding): PublishedConfig | null {
  const [config, setConfig] = useState<PublishedConfig | null>(null)
  const deployedAt = binding.lastDeployment?.deployedAt
  useEffect(() => {
    if (!deployedAt) {
      setConfig(null)
      return
    }
    let live = true
    api
      .publishedConfig(binding.id)
      .then((answer) => live && setConfig(answer.available ? answer.config : null))
      .catch(() => live && setConfig(null))
    return () => {
      live = false
    }
  }, [binding.id, deployedAt])
  return config
}
