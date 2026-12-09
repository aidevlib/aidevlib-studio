import { describe, expect, it } from 'vitest'
import { generateText } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import {
  FileMentionChip,
  SlashCommandChip,
  isLikelyFileMentionPath,
  parsePlainTextToComposerContent,
  type SlashCommandCategory
} from '../composer-token-nodes'

describe('composer-token-nodes', () => {
  it('recognizes valid file/folder paths while ignoring handles and emails', () => {
    expect(isLikelyFileMentionPath('src/renderer/App.tsx')).toBe(true)
    expect(isLikelyFileMentionPath('package.json')).toBe(true)
    expect(isLikelyFileMentionPath('AGENTS.md')).toBe(true)
    expect(isLikelyFileMentionPath('src/main/services/')).toBe(true)
    expect(isLikelyFileMentionPath('auth-api')).toBe(false)
    expect(isLikelyFileMentionPath('verifier')).toBe(false)
    expect(isLikelyFileMentionPath('https://example.com/a.ts')).toBe(false)
  })

  it('parses /team, skills, and @file mentions into atomic chips and round-trips losslessly via TipTap generateText', () => {
    const known = new Map<string, SlashCommandCategory>([
      ['team', 'workbench'],
      ['custom-skill', 'skill']
    ])

    const input = '/team --auto 修复 @src/renderer/App.tsx 和 @package.json 的白屏问题，不误判 user@example.com'
    const doc = parsePlainTextToComposerContent(input, known)

    const firstPara = doc.content[0]?.content ?? []
    expect(firstPara[0]).toEqual({
      type: 'slashCommandChip',
      attrs: { name: 'team', category: 'workbench' }
    })
    expect(
      firstPara.filter((n) => n.type === 'fileMentionChip')
    ).toEqual([
      {
        type: 'fileMentionChip',
        attrs: {
          path: 'src/renderer/App.tsx',
          name: 'App.tsx',
          isDirectory: false
        }
      },
      {
        type: 'fileMentionChip',
        attrs: {
          path: 'package.json',
          name: 'package.json',
          isDirectory: false
        }
      }
    ])

    const roundTrip = generateText(doc, [StarterKit, SlashCommandChip, FileMentionChip], {
      blockSeparator: '\n'
    })
    expect(roundTrip).toBe(input)
  })

  it('handles CJK punctuation right after @file mentions cleanly', () => {
    const input = '请排查 @src/main/auth.ts，确认刷新逻辑。'
    const doc = parsePlainTextToComposerContent(input)
    const nodes = doc.content[0]?.content ?? []
    expect(nodes).toContainEqual({
      type: 'fileMentionChip',
      attrs: {
        path: 'src/main/auth.ts',
        name: 'auth.ts',
        isDirectory: false
      }
    })
    const roundTrip = generateText(doc, [StarterKit, SlashCommandChip, FileMentionChip], {
      blockSeparator: '\n'
    })
    expect(roundTrip).toBe(input)
  })

  it('recognizes /clear and /proto as workbench slash commands', () => {
    const clearDoc = parsePlainTextToComposerContent('/clear ')
    expect(clearDoc.content[0]?.content?.[0]).toEqual({
      type: 'slashCommandChip',
      attrs: { name: 'clear', category: 'workbench' }
    })

    const protoDoc = parsePlainTextToComposerContent('/proto ')
    expect(protoDoc.content[0]?.content?.[0]).toEqual({
      type: 'slashCommandChip',
      attrs: { name: 'proto', category: 'workbench' }
    })
  })
})
