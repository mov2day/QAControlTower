import { useEffect, useState } from 'react'
import { api } from '../api'
import { folderGlob } from '../lib/rules'
import type { DirectoryListing } from '../types'

interface Props {
  bindingId: string
  /** Called with the glob for a folder, or the exact path of a file. */
  onPick: (pattern: string) => void
  onClose: () => void
}

/** Pick a folder or file from the repository instead of typing a glob and hoping it is spelled right. */
export function FolderPicker({ bindingId, onPick, onClose }: Props) {
  const [dir, setDir] = useState('')
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setListing(null)
    setError(null)
    void api
      .files(bindingId, dir)
      .then((next) => live && setListing(next))
      .catch(
        (caught) => live && setError(caught instanceof Error ? caught.message : 'Could not list the folder.'),
      )
    return () => {
      live = false
    }
  }, [bindingId, dir])

  const crumbs = dir ? dir.split('/') : []

  return (
    <div className="folder-picker" role="dialog" aria-label="Choose a folder or file">
      <div className="crumbs">
        <button type="button" className="link" onClick={() => setDir('')}>
          Repository
        </button>
        {crumbs.map((name, index) => (
          <span key={index}>
            {' / '}
            <button
              type="button"
              className="link"
              onClick={() => setDir(crumbs.slice(0, index + 1).join('/'))}
            >
              {name}
            </button>
          </span>
        ))}
      </div>
      {error && <p className="banner error">{error}</p>}
      {listing?.unavailable && (
        <p className="hint">The repository could not be listed. Type a pattern instead.</p>
      )}
      {listing && !listing.unavailable && (
        <ul className="picker-list">
          {dir !== '' && (
            <li>
              <button
                type="button"
                className="link"
                onClick={() => setDir(dir.split('/').slice(0, -1).join('/'))}
              >
                ← Up
              </button>
            </li>
          )}
          {listing.dirs.map((entry) => (
            <li key={entry.path}>
              <button type="button" className="link name" onClick={() => setDir(entry.path)}>
                {entry.name}/
              </button>
              <span className="count">{entry.files} files</span>
              <button type="button" onClick={() => onPick(folderGlob(entry.path))}>
                Use {entry.path}/**
              </button>
            </li>
          ))}
          {listing.files.slice(0, 30).map((file) => (
            <li key={file} className="file">
              <span className="name">{file}</span>
              <button
                type="button"
                aria-label={`Use file ${dir ? `${dir}/` : ''}${file}`}
                onClick={() => onPick(dir ? `${dir}/${file}` : file)}
              >
                Use this file
              </button>
            </li>
          ))}
          {listing.dirs.length === 0 && listing.files.length === 0 && <li className="hint">Nothing here.</li>}
        </ul>
      )}
      <div className="row">
        {dir !== '' && (
          <button type="button" onClick={() => onPick(folderGlob(dir))}>
            Use this whole folder ({folderGlob(dir)})
          </button>
        )}
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}
