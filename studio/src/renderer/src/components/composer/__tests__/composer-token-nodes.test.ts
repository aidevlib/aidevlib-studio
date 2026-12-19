import { describe, expect, it } from 'vitest'
import { generateText, getSchema } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import {
  CommandFlagChip,
  FileMentionChip,
  SlashCommandChip,
  isAllowedCommandFlag,
  isLikelyFileMentionPath,
  parsePlainTextToComposerContent,
  parseWorkbenchCommandInput,
  serializeComposerDocToText,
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

    const roundTrip = generateText(
      doc,
      [StarterKit, SlashCommandChip, CommandFlagChip, FileMentionChip],
      {
        blockSeparator: '\n'
      }
    )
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
    const roundTrip = generateText(
      doc,
      [StarterKit, SlashCommandChip, CommandFlagChip, FileMentionChip],
      {
        blockSeparator: '\n'
      }
    )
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

  it('parses /do, /fix, /spec, /log commands and workflow flags into commandFlagChip and round-trips losslessly', () => {
    const cases = [
      '/do --plan 新增导出 CSV 功能 @src/App.tsx',
      '/fix --plan 修复列表白屏',
      '/dev --by=impl --auto 重点兼容旧接口',
      '/dev 补充约束',
      '/spec run --auto INT-1a',
      '/spec 开放平台架构设计',
      '/log 完成登录弹窗优化',
      '/team --auto --eco 重构设置页'
    ]
    const extensions = [StarterKit, SlashCommandChip, CommandFlagChip, FileMentionChip]

    for (const input of cases) {
      const doc = parsePlainTextToComposerContent(input)
      expect(generateText(doc, extensions, { blockSeparator: '\n' })).toBe(input)
    }

    const doDoc = parsePlainTextToComposerContent('/do --plan 修复列表')
    expect(doDoc.content[0]?.content?.slice(0, 3)).toEqual([
      { type: 'slashCommandChip', attrs: { name: 'do', category: 'workbench' } },
      { type: 'text', text: ' ' },
      { type: 'commandFlagChip', attrs: { flag: '--plan', command: 'do' } }
    ])

    const specRunDoc = parsePlainTextToComposerContent('/spec run --auto DEMO-1')
    expect(specRunDoc.content[0]?.content?.filter((n) => n.type === 'commandFlagChip')).toEqual([
      { type: 'commandFlagChip', attrs: { flag: 'run', command: 'spec' } },
      { type: 'commandFlagChip', attrs: { flag: '--auto', command: 'spec' } }
    ])

    // Prose word 'run' inside normal /spec draft prompt stays text unless leading
    expect(isAllowedCommandFlag('spec', 'run')).toBe(true)
    expect(isAllowedCommandFlag('do', '--auto')).toBe(false)
    const proseDoc = parsePlainTextToComposerContent('/spec 实现 please run checks')
    expect(proseDoc.content[0]?.content?.some((n) => n.type === 'commandFlagChip')).toBe(false)
  })

  it('parses structured P2-D workbench command payloads accurately', () => {
    expect(parseWorkbenchCommandInput('/do --plan 新增用户筛选')).toEqual({
      command: 'do',
      preflight: true,
      prompt: '新增用户筛选'
    })
    expect(parseWorkbenchCommandInput('/fix 列表闪烁报错')).toEqual({
      command: 'fix',
      preflight: false,
      prompt: '列表闪烁报错'
    })
    // Studio MUST NEVER hijack native Agent `/plan`
    expect(parseWorkbenchCommandInput('/plan 梳理订单导出需求')).toBeNull()
    expect(parseWorkbenchCommandInput('/plan')).toBeNull()
    expect(parseWorkbenchCommandInput('/dev')).toEqual({
      command: 'dev',
      supplement: ''
    })
    expect(parseWorkbenchCommandInput('/dev --by=impl --auto 重点兼容旧接口')).toEqual({
      command: 'dev',
      plannerRole: 'implementer',
      executionMode: 'auto',
      supplement: '重点兼容旧接口'
    })
    expect(parseWorkbenchCommandInput('/dev --by=lead 补充性能要求')).toEqual({
      command: 'dev',
      plannerRole: 'coordinator',
      supplement: '补充性能要求'
    })
    expect(parseWorkbenchCommandInput('/spec run --auto INT-1a')).toEqual({
      command: 'spec',
      subcommand: 'run',
      planQuery: 'INT-1a',
      executionMode: 'auto'
    })
    expect(parseWorkbenchCommandInput('/spec run')).toEqual({
      command: 'spec',
      subcommand: 'run',
      planQuery: '',
      executionMode: undefined
    })
    expect(parseWorkbenchCommandInput('/spec 开放平台插件系统')).toEqual({
      command: 'spec',
      subcommand: 'draft',
      prompt: '开放平台插件系统'
    })
    expect(parseWorkbenchCommandInput('/log 补录快捷键改动')).toEqual({
      command: 'log',
      summary: '补录快捷键改动'
    })
    expect(parseWorkbenchCommandInput('/team --auto --eco 优化缓存')).toEqual({
      command: 'team',
      executionMode: 'auto',
      costProfile: 'eco',
      prompt: '优化缓存'
    })
    expect(parseWorkbenchCommandInput('普通聊天内容')).toBeNull()
  })

  it('recognizes /dev as a workbench chip and prevents chip-to-text sticking on serialization', () => {
    const devDoc = parsePlainTextToComposerContent('/dev --by=impl --auto 重点兼容旧接口')
    expect(devDoc.content[0]?.content?.slice(0, 5)).toEqual([
      { type: 'slashCommandChip', attrs: { name: 'dev', category: 'workbench' } },
      { type: 'text', text: ' ' },
      { type: 'commandFlagChip', attrs: { flag: '--by=impl', command: 'dev' } },
      { type: 'text', text: ' ' },
      { type: 'commandFlagChip', attrs: { flag: '--auto', command: 'dev' } }
    ])

    const schema = getSchema([StarterKit, SlashCommandChip, CommandFlagChip, FileMentionChip])
    const stickyDevDoc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.nodes.slashCommandChip!.create({ name: 'dev', category: 'workbench' }),
        schema.text('P1～P4 全部按推荐')
      ])
    ])
    const serialized = serializeComposerDocToText(stickyDevDoc)
    expect(serialized).toBe('/dev P1～P4 全部按推荐')
    expect(parseWorkbenchCommandInput(serialized)).toEqual({
      command: 'dev',
      supplement: 'P1～P4 全部按推荐'
    })

    const stickyFileWithPunct = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.nodes.fileMentionChip!.create({
          path: 'src/main/auth.ts',
          name: 'auth.ts',
          isDirectory: false
        }),
        schema.text('，确认刷新逻辑')
      ])
    ])
    expect(serializeComposerDocToText(stickyFileWithPunct)).toBe('@src/main/auth.ts，确认刷新逻辑')

    const stickyFileWithWord = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.nodes.fileMentionChip!.create({
          path: 'src/App.tsx',
          name: 'App.tsx',
          isDirectory: false
        }),
        schema.text('白屏')
      ])
    ])
    expect(serializeComposerDocToText(stickyFileWithWord)).toBe('@src/App.tsx 白屏')
  })

  it('supports fallbackUnknownSlashCategory for bubble formatting while ignoring filesystem paths', () => {
    const skillDoc = parsePlainTextToComposerContent('/my-skill 参数', undefined, {
      fallbackUnknownSlashCategory: 'agent'
    })
    expect(skillDoc.content[0]?.content?.[0]).toEqual({
      type: 'slashCommandChip',
      attrs: { name: 'my-skill', category: 'agent' }
    })

    const pathDoc = parsePlainTextToComposerContent('/Users/demo/app.ts 是绝对路径', undefined, {
      fallbackUnknownSlashCategory: 'agent'
    })
    expect(pathDoc.content[0]?.content?.every((n) => n.type === 'text')).toBe(true)
  })
})
