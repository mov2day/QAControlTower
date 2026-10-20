import { describe, expect, it } from 'vitest'
import { diffLines } from './diff'

describe('diffLines', () => {
  it('marks unchanged, removed and added lines in order', () => {
    expect(diffLines('a\nb\nc', 'a\nx\nc\nd')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'x' },
      { type: 'same', text: 'c' },
      { type: 'add', text: 'd' },
    ])
  })

  it('reports no changes for equal text', () => {
    expect(diffLines('same\ntext', 'same\ntext').every((line) => line.type === 'same')).toBe(true)
  })

  it('handles an empty side', () => {
    expect(diffLines('', 'a').map((l) => l.type)).toEqual(['del', 'add'])
  })
})
