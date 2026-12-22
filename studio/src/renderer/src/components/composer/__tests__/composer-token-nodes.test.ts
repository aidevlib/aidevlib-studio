import { describe, expect, it } from 'vitest'
import { generateText, getSchema } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import {
  CommandFlagChip,
  FileMentionChip,
  SlashCommandChip,
  findMisplacedWorkbenchCommand,
  isAllowedCommandFlag,
  isLikelyFileMentionPath,
  parsePlainTextToComposerContent,
  parseWorkbenchCommandInput,
  promoteWorkbenchCommandToStart,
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

  it('parses /do and /team workflow flags into commandFlagChip and round-trips losslessly', () => {
    const cases = [
      '/do --from-plan 新增导出 CSV 功能 @src/App.tsx',
      '/do --from-req --test 新增导出 CSV 功能',
      '/team --from-plan --no-test 修复列表闪烁',
      '/team --test 开放平台架构设计'
    ]
    const extensions = [StarterKit, SlashCommandChip, CommandFlagChip, FileMentionChip]

    for (const input of cases) {
      const doc = parsePlainTextToComposerContent(input)
      expect(generateText(doc, extensions, { blockSeparator: '\n' })).toBe(input)
    }

    const doDoc = parsePlainTextToComposerContent('/do --from-plan 修复列表')
    expect(doDoc.content[0]?.content?.slice(0, 3)).toEqual([
      { type: 'slashCommandChip', attrs: { name: 'do', category: 'workbench' } },
      { type: 'text', text: ' ' },
      { type: 'commandFlagChip', attrs: { flag: '--from-plan', command: 'do' } }
    ])

    const teamDoc = parsePlainTextToComposerContent('/team --no-test 修复列表')
    expect(teamDoc.content[0]?.content?.slice(0, 3)).toEqual([
      { type: 'slashCommandChip', attrs: { name: 'team', category: 'workbench' } },
      { type: 'text', text: ' ' },
      { type: 'commandFlagChip', attrs: { flag: '--no-test', command: 'team' } }
    ])

    expect(isAllowedCommandFlag('do', '--from-plan')).toBe(true)
    expect(isAllowedCommandFlag('team', '--no-test')).toBe(true)
    expect(isAllowedCommandFlag('do', '--eco')).toBe(false)
    expect(isAllowedCommandFlag('team', '--eco')).toBe(false)
    expect(isAllowedCommandFlag('team', '--max')).toBe(false)
  })

  it('parses only /do and /team workbench commands and leaves removed commands untouched', () => {
    expect(parseWorkbenchCommandInput('/do --from-plan 新增用户筛选')).toEqual({
      command: 'do',
      flow: 'from_plan',
      prompt: '新增用户筛选'
    })
    expect(parseWorkbenchCommandInput('/do --test 列表闪烁报错')).toEqual({
      command: 'do',
      testPolicy: 'tester',
      prompt: '列表闪烁报错'
    })
    expect(parseWorkbenchCommandInput('/team')).toEqual({
      command: 'team',
      prompt: ''
    })
    expect(parseWorkbenchCommandInput('/team --from-req --no-test 只改一个文案')).toEqual({
      command: 'team',
      flow: 'from_req',
      testPolicy: 'smoke_only',
      prompt: '只改一个文案'
    })
    // Studio MUST NEVER hijack native Agent `/plan` or removed `/fix` `/spec` `/log` `/dev`
    expect(parseWorkbenchCommandInput('/plan 梳理订单导出需求')).toBeNull()
    expect(parseWorkbenchCommandInput('/fix 列表闪烁报错')).toBeNull()
    expect(parseWorkbenchCommandInput('/spec 开放平台插件系统')).toBeNull()
    expect(parseWorkbenchCommandInput('/log 补录快捷键改动')).toBeNull()
    expect(parseWorkbenchCommandInput('/dev 需求描述')).toBeNull()
    expect(parseWorkbenchCommandInput('普通聊天内容')).toBeNull()
  })

  it('does not promote removed /fix, /spec, /log, or /dev commands to chips and keeps chip-to-text spacing', () => {
    for (const removed of ['/fix 报错', '/spec 架构', '/log 改动', '/dev 需求']) {
      const doc = parsePlainTextToComposerContent(removed)
      expect(doc.content[0]?.content?.some((n) => n.type === 'slashCommandChip')).toBe(false)
    }

    const schema = getSchema([StarterKit, SlashCommandChip, CommandFlagChip, FileMentionChip])
    const stickyDoDoc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.nodes.slashCommandChip!.create({ name: 'do', category: 'workbench' }),
        schema.text('P1～P4 全部按推荐')
      ])
    ])
    const serialized = serializeComposerDocToText(stickyDoDoc)
    expect(serialized).toBe('/do P1～P4 全部按推荐')
    expect(parseWorkbenchCommandInput(serialized)).toEqual({
      command: 'do',
      prompt: 'P1～P4 全部按推荐'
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

  it('formats inline built-in commands and discovered skills anywhere in a message without matching paths or URLs', () => {
    const known = new Map<string, SlashCommandCategory>([
      ['bpmn-nova', 'skill'],
      ['plan-writing', 'skill'],
      ['ops:deploy', 'agent']
    ])

    // Exact regression scenario from screenshot: repo path stays text, inline /team becomes chip
    const screenshotMsg =
      'aidevlib/bpmn-nova 的改动需求 直接再组件里面创建 一个计划 然后给出启动词 我去对应的对话执行， 然后这里冷读 可以利用当前 /team 启动实施端让他去冷读 然后把结果告诉主控 看看是否有什么需要调整的'
    const screenshotDoc = parsePlainTextToComposerContent(screenshotMsg, known, {
      fallbackUnknownSlashCategory: 'agent'
    })
    const screenshotSlashChips = (screenshotDoc.content[0]?.content ?? []).filter(
      (n) => n.type === 'slashCommandChip'
    )
    expect(screenshotSlashChips).toEqual([
      { type: 'slashCommandChip', attrs: { name: 'team', category: 'workbench' } }
    ])

    const extensions = [StarterKit, SlashCommandChip, CommandFlagChip, FileMentionChip]
    expect(generateText(screenshotDoc, extensions, { blockSeparator: '\n' })).toBe(screenshotMsg)

    // Multi-line + CJK punctuation + backticks + discovered skills + custom colon command
    const multiLine = [
      '第一行先参考（/plan-writing），再结合 `/bpmn-nova` 输出方案。',
      '/team 启动实施端，或者用 /goal 和 /ops:deploy 验证，参考 @src/team/index.ts'
    ].join('\n')
    const multiDoc = parsePlainTextToComposerContent(multiLine, known, {
      fallbackUnknownSlashCategory: 'agent'
    })

    const allSlashChips = multiDoc.content.flatMap((p) =>
      (p.content ?? []).filter((n) => n.type === 'slashCommandChip')
    )
    expect(allSlashChips).toEqual([
      { type: 'slashCommandChip', attrs: { name: 'plan-writing', category: 'skill' } },
      { type: 'slashCommandChip', attrs: { name: 'bpmn-nova', category: 'skill' } },
      { type: 'slashCommandChip', attrs: { name: 'team', category: 'workbench' } },
      { type: 'slashCommandChip', attrs: { name: 'goal', category: 'skill' } },
      { type: 'slashCommandChip', attrs: { name: 'ops:deploy', category: 'agent' } }
    ])

    const allFileChips = multiDoc.content.flatMap((p) =>
      (p.content ?? []).filter((n) => n.type === 'fileMentionChip')
    )
    expect(allFileChips).toEqual([
      {
        type: 'fileMentionChip',
        attrs: { path: 'src/team/index.ts', name: 'index.ts', isDirectory: false }
      }
    ])

    expect(generateText(multiDoc, extensions, { blockSeparator: '\n' })).toBe(multiLine)

    // Serialize through ProseMirror preserves punctuation without inserting stray spaces
    const schema = getSchema(extensions)
    const pmDoc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('先用（'),
        schema.nodes.slashCommandChip!.create({ name: 'team', category: 'workbench' }),
        schema.text('），确认一下')
      ])
    ])
    expect(serializeComposerDocToText(pmDoc)).toBe('先用（/team），确认一下')
  })

  it('never misclassifies inline filesystem paths, URLs, or unknown slash tokens as chips', () => {
    const known = new Map<string, SlashCommandCategory>([['bpmn-nova', 'skill']])
    const input =
      '检查 /etc/hosts、/tmp 目录、/api/v1/users、https://example.com/team、foo/team、/team/sub 和 /team.ts 以及 /unknown-token'
    const doc = parsePlainTextToComposerContent(input, known, {
      fallbackUnknownSlashCategory: 'agent'
    })
    const chips = (doc.content[0]?.content ?? []).filter((n) => n.type !== 'text')
    expect(chips).toEqual([])
  })

  it('lifts leading @file mentions into workbench commands and detects/promotes misplaced commands', () => {
    expect(parseWorkbenchCommandInput('@src/App.tsx /do --from-plan 修复闪烁')).toEqual({
      command: 'do',
      flow: 'from_plan',
      prompt: '@src/App.tsx 修复闪烁'
    })
    expect(parseWorkbenchCommandInput('@src/a.ts @src/b.ts /team --test 列表报错')).toEqual({
      command: 'team',
      testPolicy: 'tester',
      prompt: '@src/a.ts @src/b.ts 列表报错'
    })
    expect(parseWorkbenchCommandInput('@src/App.tsx /plan 保持原生不劫持')).toBeNull()

    expect(findMisplacedWorkbenchCommand('帮我 /do 修登录')).toEqual({
      command: 'do',
      start: 3,
      end: 6
    })
    expect(findMisplacedWorkbenchCommand('背景\n/team 报错')).toEqual({
      command: 'team',
      start: 3,
      end: 8
    })
    // Removed commands are not detected as misplaced workflow commands
    expect(findMisplacedWorkbenchCommand('帮我 /fix 修登录')).toBeNull()
    expect(findMisplacedWorkbenchCommand('帮我 /spec 写架构')).toBeNull()
    expect(findMisplacedWorkbenchCommand('帮我 /log 补录')).toBeNull()
    expect(findMisplacedWorkbenchCommand('先看下 /dev 需求')).toBeNull()

    // Valid leading commands, code spans/blocks, URLs, and file paths are ignored
    expect(findMisplacedWorkbenchCommand('/do 修登录')).toBeNull()
    expect(findMisplacedWorkbenchCommand('@src/App.tsx /do 修登录')).toBeNull()
    expect(findMisplacedWorkbenchCommand('文档里写了 `/do xxx`')).toBeNull()
    expect(findMisplacedWorkbenchCommand('```\n/do xxx\n```')).toBeNull()
    expect(findMisplacedWorkbenchCommand('https://example.com/do')).toBeNull()
    expect(findMisplacedWorkbenchCommand('src/api/do.ts')).toBeNull()
    expect(findMisplacedWorkbenchCommand('@src/do/index.ts 看看')).toBeNull()

    // Promoting lifts command and adjacent allowed flags cleanly to the start
    expect(promoteWorkbenchCommandToStart('帮我 /do 修复登录')).toBe('/do 帮我 修复登录')
    expect(promoteWorkbenchCommandToStart('帮我 /do --from-plan 修复登录')).toBe(
      '/do --from-plan 帮我 修复登录'
    )
    expect(promoteWorkbenchCommandToStart('问题如下\n/do 修复登录')).toBe('/do 问题如下\n修复登录')
    expect(promoteWorkbenchCommandToStart('请按 /team --from-req --no-test 优化缓存')).toBe(
      '/team --from-req --no-test 请按 优化缓存'
    )
  })
})
