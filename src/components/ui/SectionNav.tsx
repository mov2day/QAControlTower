import { NavLink, useNavigate } from 'react-router'
import { useNarrow } from '../../hooks/useNarrow'

export interface SectionNavItem {
  id: string
  label: string
  to: string
  /** Shown beside the label, e.g. the number of unpublished changes in that section. */
  count?: number
  countLabel?: string
}

interface Props {
  label: string
  items: SectionNavItem[]
  current: string
}

/** Sections of one page: a list beside the content on a wide screen, a single picker on a narrow one. */
export function SectionNav({ label, items, current }: Props) {
  const narrow = useNarrow(860)
  const navigate = useNavigate()
  if (narrow) {
    return (
      <label className="section-pick">
        <span>{label}</span>
        <select
          value={current}
          onChange={(event) => {
            const next = items.find((item) => item.id === event.target.value)
            if (next) navigate(next.to)
          }}
        >
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
              {item.count ? ` (${item.count} ${item.countLabel ?? 'changed'})` : ''}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <nav className="section-nav" aria-label={label}>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <NavLink
              to={item.to}
              end
              className={item.id === current ? 'active' : ''}
              aria-current={item.id === current ? 'page' : undefined}
            >
              <span>{item.label}</span>
              {item.count ? (
                <span className="change-count" title={`${item.count} ${item.countLabel ?? 'changed'}`}>
                  {item.count}
                  <span className="sr-only"> {item.countLabel ?? 'changed'}</span>
                </span>
              ) : null}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}
