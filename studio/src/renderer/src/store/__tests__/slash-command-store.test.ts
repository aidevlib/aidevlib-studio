import { describe, expect, it } from 'vitest'
import { buildKnownCommandCategories } from '../slash-command-store'

describe('slash-command-store', () => {
  it('merges discovered project/user skills while preserving workbench command categories', () => {
    const categories = buildKnownCommandCategories([
      {
        name: 'bpmn-nova',
        description: 'BPMN Nova integration skill',
        category: 'skill',
        source: 'project-skill'
      },
      {
        name: 'ops:release',
        description: 'Custom release command',
        category: 'agent',
        source: 'claude-command'
      },
      {
        // CLI also advertises /clear as agent; workbench reserved category must win
        name: 'clear',
        description: 'Clear CLI context',
        category: 'agent',
        source: 'cli-builtin'
      }
    ])

    expect(categories.get('bpmn-nova')).toBe('skill')
    expect(categories.get('ops:release')).toBe('agent')
    expect(categories.get('clear')).toBe('workbench')
    expect(categories.get('team')).toBe('workbench')
    expect(categories.get('goal')).toBe('skill')
    expect(categories.get('init')).toBe('agent')
  })
})
