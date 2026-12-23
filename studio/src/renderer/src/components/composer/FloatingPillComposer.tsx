import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import {
  AlertTriangle,
  ArrowUp,
  AtSign,
  ChevronDown,
  Command,
  CornerUpLeft,
  Eraser,
  GitFork,
  Palette,
  Paperclip,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Users,
  X,
  Zap
} from 'lucide-react'
import type {
  ChatAttachment,
  ChatDelivery,
  EffortLevel,
  PermissionMode,
  ProviderId,
  SlashCommandItem
} from '@aidevlib/agent-chat-engine'
import type { ProjectFileEntry } from '@shared/ipc-contract'
import { getComposerDraftKey, useWorkbenchStore } from '@/store/workbench-store'
import { useSlashCommandCatalog } from '@/store/slash-command-store'
import { useTeamStore } from '@/store/team-store'
import { hasPrototypeExtension } from '@/extensions/studio-extension-registry'
import { FollowUpQueue, FollowUpSend } from './FollowUpControls'
import {
  DELIVERY_LABELS,
  composerEnterAction,
  followUpKeys,
  followUpOptions,
  isCommandDraft
} from './follow-up'
import { ModelPickerPopover } from './ModelPickerPopover'
import { EffortSlider } from './EffortSlider'
import { PermissionModePicker } from './PermissionModePicker'
import { ContextUsageBadge } from './ContextUsageBadge'
import { computeActiveContextUsage } from './context-usage'
import { resolveComposerOverlayState } from './composer-placeholder'
import { ImageLightbox } from '@/components/chat/ImageLightbox'
import {
  CommandFlagChip,
  FileMentionChip,
  SlashCommandChip,
  WORKFLOW_COMMAND_ALLOWED_FLAGS,
  extractFileMentionsFromDoc,
  findMisplacedWorkbenchCommand,
  hasComposerTokens,
  isAllowedCommandFlag,
  parsePlainTextToComposerContent,
  parseWorkbenchCommandInput,
  promoteWorkbenchCommandToStart,
  resolveSlashCommandCategory,
  serializeComposerDocToText,
  type SlashCommandCategory
} from './composer-token-nodes'
import { FileTypeIcon, FolderIcon } from '@/components/file-tree'
import {
  isRasterImagePath,
  looksLikePossibleCopiedFileLabels,
  mergeUniqueAttachments,
  shouldTreatPasteAsCopiedFiles
} from '@shared/clipboard-files'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/menu'
import { PROVIDER_DISPLAY_NAMES } from '@/components/icons/ProviderIcons'
import { Tooltip } from '@/components/ui/tooltip'
import { showToast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

const EFFORT_SHORT_LABELS: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh'
}

const WORKBENCH_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    name: 'do',
    description: '协同模式（用户在场把关）：当前对话 Plan 生成临时计划 → 确认门（计划+测试）→ 延迟建角实施测试 → 主控评审 → 归档',
    inputHint: '[--from-plan|--from-req] [--test|--no-test] [需求或补充说明]',
    category: 'workbench',
    source: 'workbench'
  },
  {
    name: 'team',
    description: '自动模式（用户不在场）：当前对话 Plan 自动冻结 → 延迟建角冷读裁决 → 并行测试与实施 → 主控评审 → 归档',
    inputHint: '[--from-plan|--from-req] [--test|--no-test] [任务描述]',
    category: 'workbench',
    source: 'workbench'
  },
  {
    name: 'clear',
    description: '清除当前对话上下文（保留历史聊天记录并插入分割线）',
    category: 'workbench',
    source: 'workbench'
  },
  {
    name: 'fork',
    description: '从最近一条已完成的回复创建对话分支',
    category: 'workbench',
    source: 'workbench'
  },
  { name: 'new', description: '开启一条新对话', category: 'workbench', source: 'workbench' },
  { name: 'model', description: '切换供应商、模型或推理强度', category: 'workbench', source: 'workbench' },
  { name: 'files', description: '打开右侧工程文件目录与查看器', category: 'workbench', source: 'workbench' },
  { name: 'git', description: '打开右侧 Git 分支、改动与提交记录', category: 'workbench', source: 'workbench' },
  { name: 'term', description: '打开右侧内置本地终端', category: 'workbench', source: 'workbench' }
]

const PROTOTYPE_SLASH_COMMAND: SlashCommandItem = {
  name: 'proto',
  description: '新建交互原型设计（PC / iOS）',
  category: 'workbench',
  source: 'workbench'
}

const PROJECT_ONLY_WORKBENCH_COMMANDS = new Set([
  'do',
  'team',
  'files',
  'git',
  'term'
])

const COMPOSER_CHIP_WORKBENCH_COMMANDS = new Set(['do', 'team'])

const QUICK_FLAG_OPTIONS: Readonly<
  Record<'do' | 'team', readonly { flag: string; label: string }[]>
> = {
  do: [
    { flag: '--from-plan', label: '--from-plan 采用已有计划' },
    { flag: '--from-req', label: '--from-req 按需求重新规划' },
    { flag: '--test', label: '--test 新增测试用例' },
    { flag: '--no-test', label: '--no-test 无需新增测试' }
  ],
  team: [
    { flag: '--from-plan', label: '--from-plan 采用已有计划' },
    { flag: '--from-req', label: '--from-req 按需求重新规划' },
    { flag: '--test', label: '--test 安排测试角色' },
    { flag: '--no-test', label: '--no-test 跳过独立测试' }
  ]
}

function toggleWorkflowFlagInPlainText(plain: string, command: string, flag: string): string {
  const cmdLower = command.toLowerCase()
  const flagLower = flag.toLowerCase()
  const leadRe = new RegExp(`^\\/(${cmdLower})(?:\\s+([\\s\\S]*))?$`, 'i')
  const match = leadRe.exec(plain.trimStart())
  if (!match) return plain

  let rest = (match[2] ?? '').trimStart()
  const activeFlags: string[] = []
  while (rest.length > 0) {
    const tokMatch = /^([^\s]+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (!tokMatch?.[1] || !isAllowedCommandFlag(cmdLower, tokMatch[1])) {
      break
    }
    activeFlags.push(tokMatch[1].toLowerCase())
    rest = (tokMatch[2] ?? '').trimStart()
  }

  let nextFlags: string[]
  if (activeFlags.includes(flagLower)) {
    nextFlags = activeFlags.filter((f) => f !== flagLower)
  } else {
    nextFlags = [...activeFlags]
    if (flagLower === '--auto' || flagLower === '--confirm') {
      nextFlags = nextFlags.filter((f) => f !== '--auto' && f !== '--confirm')
    }
    if (flagLower === '--from-plan' || flagLower === '--from-req') {
      nextFlags = nextFlags.filter((f) => f !== '--from-plan' && f !== '--from-req')
    }
    if (flagLower === '--test' || flagLower === '--no-test') {
      nextFlags = nextFlags.filter((f) => f !== '--test' && f !== '--no-test')
    }
    if (flagLower === '--by=lead' || flagLower === '--by=impl') {
      nextFlags = nextFlags.filter((f) => f !== '--by=lead' && f !== '--by=impl')
    }
    if (flagLower === '--eco' || flagLower === '--balanced' || flagLower === '--max') {
      nextFlags = nextFlags.filter((f) => f !== '--eco' && f !== '--balanced' && f !== '--max')
    }
    nextFlags.push(flagLower)
  }

  const head = `/${cmdLower}${nextFlags.length > 0 ? ` ${nextFlags.join(' ')}` : ''}`
  return rest ? `${head} ${rest}` : `${head} `
}

const SOURCE_LABELS: Readonly<Partial<Record<SlashCommandItem['source'], string>>> = {
  'project-skill': '工程技能',
  'user-skill': '本机技能',
  'builtin-skill': '内置技能',
  'claude-command': '自定义',
  acp: 'CLI',
  'cli-builtin': 'CLI',
  workbench: '工作台'
}

interface FloatingPillComposerProps {
  centered?: boolean
  compact?: boolean
  onAfterSend?: () => void
}

const EMPTY_ATTACHMENTS: ChatAttachment[] = []

function formatAttachmentBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function extractEventFilePaths(files: readonly File[]): string[] {
  const getPathForFile = window.workbenchApi?.getPathForFile
  if (typeof getPathForFile !== 'function') return []
  const paths: string[] = []
  for (const file of files) {
    try {
      const p = getPathForFile(file)
      if (p) paths.push(p)
    } catch {
      // Ignore in-memory blobs without a backing file path
    }
  }
  return paths
}

export function FloatingPillComposer({
  centered = false,
  compact = false,
  onAfterSend
}: FloatingPillComposerProps): React.JSX.Element {
  const activeProjectId = useWorkbenchStore((s) => s.activeProjectId)
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId)
  const projects = useWorkbenchStore((s) => s.projects)
  const threads = useWorkbenchStore((s) => s.threads)
  const activeTurns = useWorkbenchStore((s) => s.activeTurns)
  const preferencesByProject = useWorkbenchStore((s) => s.preferencesByProject)
  const draftPermissionModeByScope = useWorkbenchStore((s) => s.draftPermissionModeByScope)
  const modelsByProvider = useWorkbenchStore((s) => s.modelsByProvider)
  const settings = useWorkbenchStore((s) => s.settings)
  const runningThreads = useWorkbenchStore((s) => s.runningThreads)
  const composerDraftSeed = useWorkbenchStore((s) => s.composerDraftSeed)
  const draftKey = getComposerDraftKey(activeThreadId, activeProjectId)
  const currentDraft = useWorkbenchStore((s) => s.composerDraftsByKey[draftKey])

  const platform = useWorkbenchStore((s) => s.platform)
  const queue = useWorkbenchStore((s) => (activeThreadId ? s.queueByThread[activeThreadId] : undefined))
  const forking = useWorkbenchStore((s) => Boolean(activeThreadId && s.forkingThreads[activeThreadId]))
  const changeQueuedMessage = useWorkbenchStore((s) => s.changeQueuedMessage)
  const forkThread = useWorkbenchStore((s) => s.forkThread)
  const sendTurn = useWorkbenchStore((s) => s.sendTurn)
  const stopActiveTurn = useWorkbenchStore((s) => s.stopActiveTurn)
  const clearActiveThreadContext = useWorkbenchStore((s) => s.clearActiveThreadContext)
  const updateActiveSelection = useWorkbenchStore((s) => s.updateActiveSelection)
  const updateActivePermissionMode = useWorkbenchStore((s) => s.updateActivePermissionMode)
  const createThreadInProject = useWorkbenchStore((s) => s.createThreadInProject)
  const openCreatePrototypeDialog = useWorkbenchStore((s) => s.openCreatePrototypeDialog)
  const addProjectByDialog = useWorkbenchStore((s) => s.addProjectByDialog)
  const renameThread = useWorkbenchStore((s) => s.renameThread)
  const setRightDrawerTab = useWorkbenchStore((s) => s.setRightDrawerTab)
  const setComposerDraftText = useWorkbenchStore((s) => s.setComposerDraftText)
  const setComposerDraftAttachments = useWorkbenchStore((s) => s.setComposerDraftAttachments)
  const clearComposerDraft = useWorkbenchStore((s) => s.clearComposerDraft)
  const promptSuggestion = useWorkbenchStore((s) =>
    activeThreadId ? (s.promptSuggestionByThread[activeThreadId] ?? null) : null
  )
  const clearPromptSuggestion = useWorkbenchStore((s) => s.clearPromptSuggestion)
  const prototypeExtEnabled = hasPrototypeExtension()

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null
  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null
  const projectPref = activeProjectId ? preferencesByProject[activeProjectId] : undefined

  const provider: ProviderId =
    activeThread?.provider ?? projectPref?.provider ?? settings.defaultProvider
  const modelId: string | null =
    activeThread?.modelId ?? projectPref?.modelId ?? settings.defaultModelId
  const effort: EffortLevel | null =
    activeThread?.effort ?? projectPref?.effort ?? settings.defaultEffort
  const scopeKey = activeProjectId ?? '__general__'
  const permissionMode: PermissionMode =
    activeThread?.permissionMode ??
    draftPermissionModeByScope[scopeKey] ??
    projectPref?.permissionMode ??
    settings.defaultPermissionMode ??
    'auto'

  const isRunning = activeThreadId ? Boolean(runningThreads[activeThreadId]) : false
  const attachments = currentDraft?.attachments ?? EMPTY_ATTACHMENTS
  const draftText = currentDraft?.text ?? ''
  const hasText = draftText.trim().length > 0
  const isChat = activeThread?.threadKind === 'chat'
  const canFollowUp = isRunning && isChat && !isCommandDraft(draftText)
  const isForkDraft = isChat && /^\/fork$/i.test(draftText.trim()) && !attachments.length
  const delivery = followUpOptions(provider, settings.queueFollowUps)
  const sendKeys = followUpKeys(settings.sendKey, platform)
  const submittingRef = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [blockedMisplacedText, setBlockedMisplacedText] = useState<string | null>(null)
  const misplacedCommand = useMemo(
    () => (isRunning ? null : findMisplacedWorkbenchCommand(draftText)),
    [draftText, isRunning]
  )
  const isMisplacedSubmitBlocked = Boolean(
    misplacedCommand && blockedMisplacedText !== null && blockedMisplacedText === draftText.trim()
  )
  const [editorIsEmpty, setEditorIsEmpty] = useState(
    () => (currentDraft?.text ?? '').length === 0
  )
  const [isComposing, setIsComposing] = useState(false)
  const placeholderText = `给 ${PROVIDER_DISPLAY_NAMES[provider]} 发消息`
  const overlayState = resolveComposerOverlayState({
    activeThreadId,
    isRunning,
    editorIsEmpty,
    hasText,
    isComposing,
    hasAttachments: attachments.length > 0,
    promptSuggestion,
    placeholderText
  })
  const activePromptSuggestion = overlayState.kind === 'suggestion' ? overlayState.text : null
  const activeWorkflowMeta = useMemo(() => {
    const parsed = parseWorkbenchCommandInput(draftText)
    if (!parsed) return null
    const cmd = parsed.command
    const activeFlags = new Set<string>()
    if (parsed.flow === 'from_plan') activeFlags.add('--from-plan')
    if (parsed.flow === 'from_req') activeFlags.add('--from-req')
    if (parsed.testPolicy === 'tester') activeFlags.add('--test')
    if (parsed.testPolicy === 'smoke_only') activeFlags.add('--no-test')
    return {
      command: cmd,
      activeFlags,
      options: QUICK_FLAG_OPTIONS[cmd]
    }
  }, [draftText])
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const [previewImage, setPreviewImage] = useState<{ src: string; name: string } | null>(null)

  // @ file mention state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionResults, setMentionResults] = useState<ProjectFileEntry[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)

  // / slash command & skills state (shared with read-only user bubbles via slash-command-store)
  const { cliCommands, knownCategories: knownCommandCategories } = useSlashCommandCatalog(
    provider,
    activeProject?.rootPath
  )
  const [slashQuery, setSlashQuery] = useState<string | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const slashListRef = useRef<HTMLDivElement | null>(null)
  const mentionListRef = useRef<HTMLDivElement | null>(null)
  const pendingMenuActionRef = useRef<'mention' | 'slash' | null>(null)
  const dragDepthRef = useRef(0)
  const draftKeyRef = useRef(draftKey)
  const isHydratingDraftRef = useRef(false)
  const lastAppliedSeedNonceRef = useRef<number>(composerDraftSeed?.nonce ?? 0)

  const allSlashCommands = useMemo<SlashCommandItem[]>(() => {
    const seen = new Set<string>()
    const merged: SlashCommandItem[] = []
    for (const wb of WORKBENCH_SLASH_COMMANDS) {
      if (wb.name === 'fork' && !isChat) continue
      if (!activeProject && PROJECT_ONLY_WORKBENCH_COMMANDS.has(wb.name)) continue
      if (!seen.has(wb.name)) {
        seen.add(wb.name)
        merged.push(wb)
      }
    }
    if (prototypeExtEnabled && !seen.has(PROTOTYPE_SLASH_COMMAND.name)) {
      seen.add(PROTOTYPE_SLASH_COMMAND.name)
      merged.push(PROTOTYPE_SLASH_COMMAND)
    }
    for (const item of cliCommands) {
      if (item.name === 'fork') continue
      if (!seen.has(item.name)) {
        seen.add(item.name)
        merged.push(item)
      }
    }
    return merged
  }, [cliCommands, activeProject, prototypeExtEnabled, isChat])

  const filteredSlash = useMemo<SlashCommandItem[]>(() => {
    if (slashQuery === null) return []
    const q = slashQuery.trim().toLowerCase()
    if (!q) return allSlashCommands
    return allSlashCommands
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        const aExact = a.name.toLowerCase() === q ? 0 : 1
        const bExact = b.name.toLowerCase() === q ? 0 : 1
        if (aExact !== bExact) return aExact - bExact
        const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1
        const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1
        if (aStarts !== bStarts) return aStarts - bStarts
        const aWb = a.source === 'workbench' ? 0 : 1
        const bWb = b.source === 'workbench' ? 0 : 1
        return aWb - bWb
      })
  }, [allSlashCommands, slashQuery])

  // Keep latest interactive state in a ref so TipTap's handleKeyDown never reads stale closures
  const keyStateRef = useRef({
    isRunning,
    hasText,
    hasAttachments: attachments.length > 0,
    activePromptSuggestion,
    sendKey: settings.sendKey,
    mentionQuery,
    mentionResults,
    mentionIndex,
    slashQuery,
    filteredSlash,
    slashIndex,
    knownCommandCategories,
    activeProjectPath: activeProject?.rootPath ?? null,
    submit: (_alternate: boolean) => {},
    stop: () => {},
    pickMention: (_entry: ProjectFileEntry) => {},
    pickSlash: (_item: SlashCommandItem) => {},
    acceptPromptSuggestion: () => {},
    dismissPromptSuggestion: () => {}
  })

  const editor = useEditor({
    content: parsePlainTextToComposerContent(currentDraft?.text ?? '', knownCommandCategories),
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        horizontalRule: false,
        codeBlock: false
      }),
      SlashCommandChip,
      CommandFlagChip,
      FileMentionChip
    ],
    onCreate: ({ editor: ed }) => {
      setEditorIsEmpty(ed.isEmpty && ed.state.doc.childCount <= 1)
    },
    onTransaction: ({ editor: ed }) => {
      setEditorIsEmpty(ed.isEmpty && ed.state.doc.childCount <= 1)
    },
    editorProps: {
      attributes: {
        class: cn(
          'tiptap-composer thin-scroll max-h-[208px] min-h-[24px] w-full overflow-y-auto text-[var(--text-primary)]',
          compact ? 'text-[14px] leading-[1.5]' : 'text-[15px] leading-[1.55]'
        )
      },
      handleKeyDown: (_view, event) => {
        // Mandatory CJK IME guard (enforced by ime-enter-guard oxlint plugin)
        if (event.isComposing || event.keyCode === 229) {
          return false
        }
        const st = keyStateRef.current

        if (event.key === 'Escape') {
          if (st.mentionQuery !== null) {
            setMentionQuery(null)
            return true
          }
          if (st.slashQuery !== null) {
            setSlashQuery(null)
            return true
          }
          if (st.isRunning) {
            st.stop()
            return true
          }
          if (st.activePromptSuggestion) {
            st.dismissPromptSuggestion()
            return true
          }
          return false
        }

        if (st.mentionQuery !== null && st.mentionResults.length > 0) {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setMentionIndex((i) => (i + 1) % st.mentionResults.length)
            return true
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            setMentionIndex((i) => (i - 1 + st.mentionResults.length) % st.mentionResults.length)
            return true
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault()
            const pick = st.mentionResults[st.mentionIndex]
            if (pick) st.pickMention(pick)
            return true
          }
        }

        if (st.slashQuery !== null && st.filteredSlash.length > 0) {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setSlashIndex((i) => (i + 1) % st.filteredSlash.length)
            return true
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            setSlashIndex((i) => (i - 1 + st.filteredSlash.length) % st.filteredSlash.length)
            return true
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault()
            const pick = st.filteredSlash[st.slashIndex]
            if (pick) st.pickSlash(pick)
            return true
          }
        }

        if (
          st.activePromptSuggestion &&
          !st.hasText &&
          !st.hasAttachments &&
          (event.key === 'Tab' || event.key === 'ArrowRight')
        ) {
          event.preventDefault()
          st.acceptPromptSuggestion()
          return true
        }

        if (event.key === 'Enter') {
          const action = composerEnterAction(event, st.sendKey, st.isRunning)
          if (!action) return false
          event.preventDefault()
          if (!event.repeat) st.submit(action === 'alternate')
          return true
        }
        return false
      }
    },
    onUpdate: ({ editor: ed }) => {
      if (isHydratingDraftRef.current) return
      const { from, empty } = ed.state.selection
      const $from = ed.state.selection.$from
      const paraStart = $from.start()
      const beforeInPara = ed.state.doc.textBetween(paraStart, from, '\n', '\ufffc')

      // Live auto-format leading or inline known `/command ` and leading workflow flags `<flag> `
      if (empty && !ed.view.composing) {
        const autoCmdMatch =
          /(?:^|[\s\ufffc(（[【「『《"'`,，。；;：！!？?、])(\/([a-zA-Z0-9:_-]+)\s)$/.exec(
            beforeInPara
          )
        if (autoCmdMatch?.[1] && autoCmdMatch[2]) {
          const cmdName = autoCmdMatch[2]
          const category = resolveSlashCommandCategory(
            cmdName,
            keyStateRef.current.knownCommandCategories
          )
          if (category) {
            const replaceFrom = from - autoCmdMatch[1].length
            setSlashQuery(null)
            ed.chain()
              .deleteRange({ from: replaceFrom, to: from })
              .insertContent([
                { type: 'slashCommandChip', attrs: { name: cmdName, category } },
                { type: 'text', text: ' ' }
              ])
              .run()
            return
          }
        }

        if (paraStart === 1) {
          const firstNode = ed.state.doc.firstChild?.firstChild
          if (firstNode?.type.name === 'slashCommandChip') {
            const activeCmd = String(firstNode.attrs.name ?? '').toLowerCase()
            if (activeCmd in WORKFLOW_COMMAND_ALLOWED_FLAGS) {
              const afterChipsMatch = /^(?:\ufffc\s*)+([^\s\ufffc]+)\s$/.exec(beforeInPara)
              if (afterChipsMatch?.[1] && isAllowedCommandFlag(activeCmd, afterChipsMatch[1])) {
                const flagToken = afterChipsMatch[1].toLowerCase()
                const replaceFrom = from - afterChipsMatch[1].length - 1
                ed.chain()
                  .deleteRange({ from: replaceFrom, to: from })
                  .insertContent([
                    {
                      type: 'commandFlagChip',
                      attrs: { flag: flagToken, command: activeCmd }
                    },
                    { type: 'text', text: ' ' }
                  ])
                  .run()
                return
              }
            }
          }
        }
      }

      const plain = serializeComposerDocToText(ed.state.doc)
      setComposerDraftText(draftKeyRef.current, plain)

      // Detect @file mention right before cursor (supports adjacent chips via \ufffc sentinel)
      const mentionMatch = /(?:^|[\s\ufffc])@([^\s@\ufffc]*)$/.exec(beforeInPara)
      if (mentionMatch && keyStateRef.current.activeProjectPath) {
        setMentionQuery(mentionMatch[1] ?? '')
        setMentionIndex(0)
        setSlashQuery(null)
        return
      }
      setMentionQuery(null)

      // Detect /command or /skill right before cursor (supports hyphen, colon, underscore, CJK search)
      const slashMatch = /(?:^|[\s\ufffc])\/([^\s/\ufffc]*)$/.exec(beforeInPara)
      if (slashMatch) {
        setSlashQuery(slashMatch[1] ?? '')
        setSlashIndex(0)
      } else {
        setSlashQuery(null)
      }
    }
  })

  // Scroll keyboard-highlighted item into view inside slash & mention popups
  useEffect(() => {
    const container = slashListRef.current
    if (!container || slashQuery === null) return
    const activeEl = container.querySelector<HTMLElement>('[data-active="true"]')
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [slashIndex, slashQuery])

  useEffect(() => {
    const container = mentionListRef.current
    if (!container || mentionQuery === null) return
    const activeEl = container.querySelector<HTMLElement>('[data-active="true"]')
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [mentionIndex, mentionQuery])

  // turn.started can remount the composer before the send receipt clears the store.
  // Let the currently mounted editor consume the clear, without rewriting each keystroke.
  useLayoutEffect(() => {
    const switched = draftKeyRef.current !== draftKey
    draftKeyRef.current = draftKey
    if (switched) {
      setIsComposing(false)
    }
    if (!editor || editor.isDestroyed) return
    const savedText = useWorkbenchStore.getState().composerDraftsByKey[draftKey]?.text ?? ''
    const currentText = serializeComposerDocToText(editor.state.doc)
    if (!switched && !hasText && !currentText.trim()) return
    if (currentText !== savedText) {
      isHydratingDraftRef.current = true
      try {
        editor.commands.setContent(
          parsePlainTextToComposerContent(savedText, keyStateRef.current.knownCommandCategories),
          { emitUpdate: false }
        )
      } finally {
        isHydratingDraftRef.current = false
      }
    }
  }, [draftKey, editor, hasText])

  // Re-hydrate unfocused draft chips once async project/user skills finish loading
  useEffect(() => {
    if (!editor || editor.isDestroyed || editor.isFocused || editor.view.composing) return
    const currentText = serializeComposerDocToText(editor.state.doc)
    if (!currentText.includes('/')) return
    let currentChipCount = 0
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'slashCommandChip') currentChipCount += 1
    })
    const parsed = parsePlainTextToComposerContent(currentText, knownCommandCategories)
    const nextChipCount = parsed.content.reduce(
      (sum, para) =>
        sum + (para.content ?? []).filter((n) => n.type === 'slashCommandChip').length,
      0
    )
    if (nextChipCount > currentChipCount) {
      isHydratingDraftRef.current = true
      try {
        editor.commands.setContent(parsed, { emitUpdate: false })
      } finally {
        isHydratingDraftRef.current = false
      }
    }
  }, [editor, knownCommandCategories])

  // Apply newly seeded draft (e.g. from prompt suggestion, reuse button, or file viewer @ button)
  useEffect(() => {
    if (!composerDraftSeed || !editor || editor.isDestroyed) return
    if (composerDraftSeed.nonce === lastAppliedSeedNonceRef.current) return
    lastAppliedSeedNonceRef.current = composerDraftSeed.nonce
    isHydratingDraftRef.current = true
    try {
      editor.commands.setContent(
        parsePlainTextToComposerContent(
          composerDraftSeed.text,
          keyStateRef.current.knownCommandCategories
        ),
        {
          emitUpdate: false
        }
      )
      editor.commands.focus('end')
    } finally {
      isHydratingDraftRef.current = false
    }
  }, [composerDraftSeed, editor])

  // Fetch fuzzy project files whenever @mention query changes
  useEffect(() => {
    if (mentionQuery === null || !activeProject) {
      return
    }
    let cancelled = false
    void window.workbenchApi
      .searchProjectFiles(activeProject.rootPath, mentionQuery)
      .then((files) => {
        if (!cancelled) {
          setMentionResults(files)
          setMentionIndex(0)
        }
      })
    return () => {
      cancelled = true
    }
  }, [mentionQuery, activeProject])

  const insertMentionFile = useCallback(
    (entry: ProjectFileEntry) => {
      if (!editor) return
      const { from } = editor.state.selection
      const paraStart = editor.state.selection.$from.start()
      const before = editor.state.doc.textBetween(paraStart, from, '\n', '\ufffc')
      const match = /@([^\s@\ufffc]*)$/.exec(before)
      if (match) {
        const deleteFrom = from - match[0].length
        editor
          .chain()
          .focus()
          .deleteRange({ from: deleteFrom, to: from })
          .insertContent([
            {
              type: 'fileMentionChip',
              attrs: {
                path: entry.relativePath,
                name: entry.name,
                isDirectory: false
              }
            },
            { type: 'text', text: ' ' }
          ])
          .run()
      }
      setMentionQuery(null)
    },
    [editor]
  )

  const handleOpenNewPrototype = useCallback(async () => {
    const targetId = activeProject?.id ?? projects[0]?.id
    if (targetId) {
      openCreatePrototypeDialog(targetId)
      return
    }
    showToast('请先添加一个本地工程后再新建原型设计', 'info')
    const added = await addProjectByDialog({ createThread: false })
    if (added) {
      openCreatePrototypeDialog(added.id)
    }
  }, [activeProject?.id, addProjectByDialog, openCreatePrototypeDialog, projects])

  const handleClearContext = useCallback(async () => {
    if (isRunning) {
      showToast('请先停止当前生成后再清除上下文', 'info')
      return
    }
    if (!activeThreadId) {
      showToast('当前对话暂无可清除的上下文', 'info')
      return
    }
    try {
      const res = await clearActiveThreadContext()
      if (res.cleared) {
        showToast('已清除上下文，历史聊天记录已保留', 'success')
        onAfterSend?.()
      } else if (res.reason === 'running') {
        showToast('请先停止当前生成后再清除上下文', 'info')
      } else {
        showToast('当前对话暂无可清除的上下文', 'info')
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '清除上下文失败', 'error')
    }
  }, [activeThreadId, clearActiveThreadContext, isRunning, onAfterSend])

  const handleFork = useCallback(async () => {
    if (!activeThreadId || !isChat) {
      showToast('请先打开有已完成回复的普通对话', 'info')
      return
    }
    if (submittingRef.current || useWorkbenchStore.getState().forkingThreads[activeThreadId]) return
    const key = draftKeyRef.current
    const draft = useWorkbenchStore.getState().composerDraftsByKey[key]
    try {
      await forkThread(activeThreadId)
      if (
        draft &&
        /^\/fork$/i.test(draft.text.trim()) &&
        useWorkbenchStore.getState().composerDraftsByKey[key] === draft
      ) {
        setComposerDraftText(key, '')
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '新建对话分支失败', 'error')
    }
  }, [activeThreadId, forkThread, isChat, setComposerDraftText])

  const selectSlashCommand = useCallback(
    (item: SlashCommandItem) => {
      if (!editor) return
      const { from } = editor.state.selection
      const paraStart = editor.state.selection.$from.start()
      const before = editor.state.doc.textBetween(paraStart, from, '\n', '\ufffc')
      const match = /\/([^\s/\ufffc]*)$/.exec(before)
      const deleteFrom = match ? from - match[0].length : from

      setSlashQuery(null)

      if (item.name === 'fork') {
        if (!/^\/fork$/i.test(serializeComposerDocToText(editor.state.doc).trim())) {
          editor.chain().focus().deleteRange({ from: deleteFrom, to: from }).run()
        }
        void handleFork()
        return
      }

      if (item.name === 'model' && isRunning) {
        showToast('当前回合结束后可切换模型', 'info')
        return
      }

      if (item.category === 'workbench') {
        if (COMPOSER_CHIP_WORKBENCH_COMMANDS.has(item.name)) {
          editor
            .chain()
            .focus()
            .deleteRange({ from: deleteFrom, to: from })
            .insertContent([
              {
                type: 'slashCommandChip',
                attrs: { name: item.name, category: 'workbench' }
              },
              { type: 'text', text: ' ' }
            ])
            .run()
          return
        }
        editor.chain().focus().deleteRange({ from: deleteFrom, to: from }).run()
        if (item.name === 'clear') {
          void handleClearContext()
        } else if (item.name === 'proto') {
          void handleOpenNewPrototype()
        } else if (item.name === 'new') {
          void createThreadInProject(activeProjectId)
        } else if (item.name === 'model') {
          setModelPickerOpen(true)
        } else if (item.name === 'files' && activeProjectId) {
          setRightDrawerTab('files')
        } else if (item.name === 'git' && activeProjectId) {
          setRightDrawerTab('git')
        } else if (item.name === 'term' && activeProjectId) {
          setRightDrawerTab('terminal')
        }
        return
      }

      // Skill or Agent CLI slash command: insert formatted chip that serializes cleanly to `/name `
      const chipCategory: SlashCommandCategory =
        item.category === 'skill' ? 'skill' : 'agent'
      editor
        .chain()
        .focus()
        .deleteRange({ from: deleteFrom, to: from })
        .insertContent([
          {
            type: 'slashCommandChip',
            attrs: { name: item.name, category: chipCategory }
          },
          { type: 'text', text: ' ' }
        ])
        .run()
    },
    [
      activeProjectId,
      createThreadInProject,
      editor,
      handleClearContext,
      handleFork,
      handleOpenNewPrototype,
      isRunning,
      setRightDrawerTab
    ]
  )

  const handleLocalFilePaths = useCallback(
    async (paths: readonly string[], targetDraftKey?: string): Promise<number> => {
      const cleanPaths = paths.map((p) => p.trim()).filter(Boolean)
      if (cleanPaths.length === 0) return 0
      const resolved = await window.workbenchApi.resolveLocalFileAttachments(
        cleanPaths,
        activeProject?.rootPath ?? null
      )
      if (resolved.length > 0) {
        const key = targetDraftKey ?? draftKeyRef.current
        const prev = useWorkbenchStore.getState().composerDraftsByKey[key]?.attachments ?? []
        setComposerDraftAttachments(key, mergeUniqueAttachments(prev, resolved))
      }
      return resolved.length
    },
    [activeProject?.rootPath, setComposerDraftAttachments]
  )

  const insertPastedPlainText = useCallback(
    (pastedText: string) => {
      if (!editor || !pastedText) return
      const currentText = serializeComposerDocToText(editor.state.doc).trim()
      if (!currentText) {
        const parsed = parsePlainTextToComposerContent(
          pastedText,
          keyStateRef.current.knownCommandCategories
        )
        if (hasComposerTokens(parsed)) {
          editor.commands.setContent(parsed, { emitUpdate: true })
          editor.commands.focus('end')
          return
        }
      }
      editor.view.pasteText(pastedText)
    },
    [editor]
  )

  const handleFilesSelected = useCallback(
    async (files: FileList | File[]) => {
      const incoming = Array.from(files)
      if (incoming.length === 0) return

      const getPathForFile = window.workbenchApi?.getPathForFile
      const localPaths: string[] = []
      const inMemoryFiles: File[] = []
      for (const file of incoming) {
        let localPath = ''
        if (typeof getPathForFile === 'function') {
          try {
            localPath = getPathForFile(file)
          } catch {
            localPath = ''
          }
        }
        if (localPath) {
          localPaths.push(localPath)
        } else {
          inMemoryFiles.push(file)
        }
      }

      let addedCount = await handleLocalFilePaths(localPaths)

      const nextImages: ChatAttachment[] = []
      for (const file of inMemoryFiles) {
        if (file.type.startsWith('image/')) {
          const base64 = await readFileAsBase64(file)
          nextImages.push({
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'image',
            name: file.name || 'image.png',
            mimeType: file.type || 'image/png',
            base64,
            sizeBytes: file.size
          })
        }
      }
      if (nextImages.length > 0) {
        const key = draftKeyRef.current
        const prev = useWorkbenchStore.getState().composerDraftsByKey[key]?.attachments ?? []
        setComposerDraftAttachments(key, mergeUniqueAttachments(prev, nextImages))
        addedCount += nextImages.length
      }

      if (addedCount === 0) {
        showToast('无法读取所选文件或暂不支持该类型', 'info')
      }
    },
    [handleLocalFilePaths, setComposerDraftAttachments]
  )

  const handleSubmit = useCallback(async (
    requested?: ChatDelivery,
    options?: { allowMisplacedCommand?: boolean }
  ) => {
    if (!editor || submittingRef.current) return
    const text = serializeComposerDocToText(editor.state.doc).trim()
    const key = draftKeyRef.current
    const currentAtts = useWorkbenchStore.getState().composerDraftsByKey[key]?.attachments ?? []
    if (!text && currentAtts.length === 0) return
    if (/^\/fork(?:\s|$)/i.test(text)) {
      if (!/^\/fork$/i.test(text) || currentAtts.length > 0) {
        showToast('请单独使用 /fork，再在新分支中输入消息或添加附件', 'info')
        return
      }
      await handleFork()
      return
    }
    if (isRunning && (!isChat || isCommandDraft(text))) {
      showToast('请等待当前回合结束后再发送', 'info')
      return
    }

    if (/^\/clear$/i.test(text) && currentAtts.length === 0) {
      isHydratingDraftRef.current = true
      try {
        editor.commands.clearContent(false)
      } finally {
        isHydratingDraftRef.current = false
      }
      clearComposerDraft(key)
      setMentionQuery(null)
      setSlashQuery(null)
      await handleClearContext()
      return
    }

    if (/^\/proto(?:type)?$/i.test(text) && currentAtts.length === 0 && prototypeExtEnabled) {
      isHydratingDraftRef.current = true
      try {
        editor.commands.clearContent(false)
      } finally {
        isHydratingDraftRef.current = false
      }
      clearComposerDraft(key)
      setMentionQuery(null)
      setSlashQuery(null)
      void handleOpenNewPrototype()
      return
    }

    const parsedCommand = parseWorkbenchCommandInput(text)
    if (parsedCommand) {
      const targetProjectId = activeThread?.projectId ?? activeProjectId
      const resetEditorInput = (): void => {
        isHydratingDraftRef.current = true
        try {
          editor.commands.clearContent(false)
        } finally {
          isHydratingDraftRef.current = false
        }
        clearComposerDraft(key)
        setMentionQuery(null)
        setSlashQuery(null)
      }

      if (parsedCommand.command === 'do' || parsedCommand.command === 'team') {
        const workflowMode = parsedCommand.command
        if (!targetProjectId) {
          showToast(
            `请先选择或添加一个本地工程后再使用 /${workflowMode}`,
            'info'
          )
          return
        }
        const hasHistory = Boolean(
          activeThreadId && useWorkbenchStore.getState().activeTurns.length > 0
        )
        if (!parsedCommand.prompt && !hasHistory) {
          showToast(
            `请先在对话中讨论需求后再发 /${workflowMode}，或直接输入 /${workflowMode} <任务描述>`,
            'info'
          )
          editor.chain().focus('end').run()
          return
        }
        resetEditorInput()
        try {
          let resolvedThreadId = activeThreadId
          let currentTitle = activeThread?.title ?? ''
          if (!resolvedThreadId) {
            const created = await createThreadInProject(targetProjectId)
            resolvedThreadId = created.id
            currentTitle = created.title
          }
          if (parsedCommand.prompt && (currentTitle === '新对话' || !currentTitle.trim())) {
            const prefix = workflowMode === 'do' ? 'Do' : 'Team'
            const shortTitle = `${prefix} · ${parsedCommand.prompt.split(/\r?\n/)[0]?.slice(0, 26) ?? '协同任务'}`
            void renameThread(resolvedThreadId, shortTitle)
          }
          const run = await useTeamStore.getState().startWorkflowRun({
            projectId: targetProjectId,
            sourceThreadId: resolvedThreadId,
            workflowMode,
            ...(parsedCommand.prompt ? { prompt: parsedCommand.prompt } : {}),
            ...(parsedCommand.flow ? { flow: parsedCommand.flow } : {}),
            ...(parsedCommand.testPolicy ? { testPolicy: parsedCommand.testPolicy } : {}),
            preferredProvider: provider,
            preferredModelId: modelId,
            preferredEffort: effort,
            permissionMode
          })
          showToast(
            workflowMode === 'do'
              ? run.guidedFlow === 'from_plan'
                ? '已采用已有计划并写入临时文件，请确认计划与测试用例…'
                : '已在当前对话启动 Plan 模式生成临时计划，完成后请你确认…'
              : run.guidedFlow === 'from_plan'
                ? '已采用已有计划并自动冻结，正在创建角色并派发冷读…'
                : '已在当前对话启动 /team 自动模式，生成临时计划后将自动冻结推进…',
            'success'
          )
          onAfterSend?.()
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : `启动 /${workflowMode} 失败`,
            'error'
          )
        }
        return
      }
    }

    // Never silently drop a misplaced workbench workflow command (e.g. `帮我 /do 修复登录`)
    if (!parsedCommand && !options?.allowMisplacedCommand && !isRunning) {
      const misplaced = findMisplacedWorkbenchCommand(text)
      if (misplaced) {
        setBlockedMisplacedText(text)
        showToast(
          `/${misplaced.command} 不在句首，未触发工作流；可点击上方「移到句首并执行」或「按普通消息发送」`,
          'info'
        )
        return
      }
    }
    setBlockedMisplacedText(null)

    // Merge any inline @file chips into turn attachments (deduplicated) before clearing editor
    const inlineFiles = extractFileMentionsFromDoc(editor.state.doc)
    const toSendAttachments: ChatAttachment[] = [...currentAtts]
    for (const file of inlineFiles) {
      if (!toSendAttachments.some((a) => a.kind === 'file' && a.path === file.path)) {
        toSendAttachments.push({
          id: `file-${file.path}`,
          kind: 'file',
          name: file.name,
          mimeType: 'text/plain',
          path: file.path
        })
      }
    }
    submittingRef.current = true
    setSubmitting(true)
    setMentionQuery(null)
    setSlashQuery(null)
    try {
      await sendTurn(
        text,
        toSendAttachments,
        undefined,
        isRunning ? requested ?? delivery.primary : undefined
      )
      onAfterSend?.()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发送失败，已保留草稿', 'error')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }, [
    activeProjectId,
    activeThread,
    activeThreadId,
    clearComposerDraft,
    createThreadInProject,
    editor,
    delivery.primary,
    effort,
    handleClearContext,
    handleFork,
    handleOpenNewPrototype,
    isChat,
    isRunning,
    modelId,
    onAfterSend,
    permissionMode,
    prototypeExtEnabled,
    provider,
    renameThread,
    sendTurn
  ])

  const acceptPromptSuggestion = useCallback(() => {
    if (!editor || !activeThreadId || !activePromptSuggestion) return
    const text = activePromptSuggestion
    editor.commands.setContent(
      parsePlainTextToComposerContent(text, keyStateRef.current.knownCommandCategories),
      { emitUpdate: true }
    )
    editor.commands.focus('end')
  }, [activePromptSuggestion, activeThreadId, editor])

  const dismissPromptSuggestion = useCallback(() => {
    if (!activeThreadId) return
    clearPromptSuggestion(activeThreadId)
  }, [activeThreadId, clearPromptSuggestion])

  const handlePromoteMisplacedCommand = useCallback(
    (submitAfter: boolean) => {
      if (!editor) return
      const currentPlain = serializeComposerDocToText(editor.state.doc)
      const promoted = promoteWorkbenchCommandToStart(currentPlain)
      if (promoted === currentPlain) return
      setBlockedMisplacedText(null)
      editor.commands.setContent(
        parsePlainTextToComposerContent(promoted, keyStateRef.current.knownCommandCategories),
        { emitUpdate: true }
      )
      editor.commands.focus('end')
      if (submitAfter) {
        queueMicrotask(() => {
          void handleSubmit(undefined, { allowMisplacedCommand: true })
        })
      }
    },
    [editor, handleSubmit]
  )

  // Sync latest handlers & popup state into ref every render
  useEffect(() => {
    keyStateRef.current = {
      isRunning,
      hasText,
      hasAttachments: attachments.length > 0,
      activePromptSuggestion,
      sendKey: settings.sendKey,
      mentionQuery,
      mentionResults,
      mentionIndex,
      slashQuery,
      filteredSlash,
      slashIndex,
      knownCommandCategories,
      activeProjectPath: activeProject?.rootPath ?? null,
      acceptPromptSuggestion,
      dismissPromptSuggestion,
      submit: (alternate) => {
        if (alternate && canFollowUp) {
          // Only a labelled, explicit action may stop the current run.
          if (delivery.alternate === 'interrupt') {
            showToast('此 Agent 不支持本轮追加，请选择下轮发送或在菜单中中断并发送', 'info')
            return
          }
          const head = queue?.[0]
          if (
            !hasText &&
            !attachments.length &&
            delivery.alternate === 'now' &&
            head?.state === 'waiting' &&
            head.delivery === 'next' &&
            head.provider === provider
          ) {
            void changeQueuedMessage({ threadId: head.threadId, id: head.id, action: 'now' }).catch(
              (err) => showToast(err instanceof Error ? err.message : '立即发送失败', 'error')
            )
            return
          }
          void handleSubmit(delivery.alternate)
          return
        }
        void handleSubmit()
      },
      stop: () => {
        void stopActiveTurn()
      },
      pickMention: insertMentionFile,
      pickSlash: selectSlashCommand
    }
  })

  const activeModels = useMemo(
    () => modelsByProvider[provider] ?? [],
    [modelsByProvider, provider]
  )
  const activeModelObj = activeModels.find((m) => m.id === modelId) ?? activeModels[0]
  const showEffortPill = Boolean(activeModelObj && activeModelObj.efforts.length > 0 && effort)
  const hasDraft = hasText || attachments.length > 0
  const canSend = hasDraft && !submitting && !(isForkDraft && forking)
  const supportsCompact = useMemo(
    () => cliCommands.some((c) => c.name.toLowerCase() === 'compact'),
    [cliCommands]
  )
  const contextUsageSummary = useMemo(
    () =>
      computeActiveContextUsage(
        activeThreadId ? activeTurns : [],
        provider,
        modelId,
        activeModels
      ),
    [activeModels, activeThreadId, activeTurns, modelId, provider]
  )

  const handleCompactContext = useCallback(async () => {
    if (isRunning || !activeThreadId) return
    await sendTurn('/compact')
    onAfterSend?.()
  }, [activeThreadId, isRunning, onAfterSend, sendTurn])

  const insertTriggerChar = useCallback(
    (char: '@' | '/') => {
      if (!editor) return
      const plain = serializeComposerDocToText(editor.state.doc)
      const needsSpace = plain.length > 0 && !/\s$/.test(plain)
      editor
        .chain()
        .focus('end')
        .insertContent(`${needsSpace ? ' ' : ''}${char}`)
        .run()
    },
    [editor]
  )

  const handlePlusMenuOpenChangeComplete = useCallback(
    (isOpen: boolean) => {
      if (isOpen) return
      const action = pendingMenuActionRef.current
      if (!action) return
      pendingMenuActionRef.current = null
      requestAnimationFrame(() => {
        insertTriggerChar(action === 'mention' ? '@' : '/')
      })
    },
    [insertTriggerChar]
  )

  const sendHint = canFollowUp
    ? `${sendKeys.primary} ${DELIVERY_LABELS[delivery.primary]}` +
      (delivery.alternate === 'interrupt' ? '' : ` · ${sendKeys.alternate} ${DELIVERY_LABELS[delivery.alternate]}`)
    : `${sendKeys.primary} 发送`
  const captionHint = activeProject
    ? `@ 引用文件 · / 技能与指令 · ${sendHint}`
    : `/ 技能与指令 · ${sendHint}`

  return (
    <div
      className={cn(
        'relative mx-auto w-full',
        compact ? 'max-w-[48rem] px-2.5 pb-2.5' : 'max-w-[var(--wb-composer-max-w,64rem)]',
        !compact && (centered ? 'px-4' : 'px-4 pb-2.5')
      )}
    >
      {/* Fixed-height @ file mention popup */}
      {mentionQuery !== null && mentionResults.length > 0 && (
        <div className="absolute right-4 bottom-full left-4 z-40 mb-2 flex h-[240px] flex-col overflow-hidden rounded-2xl bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)] backdrop-blur-xl">
          <div className="shrink-0 border-b border-[var(--border-whisper)] px-4 py-2 text-[11px] font-medium text-[var(--text-tertiary)]">
            引用当前工程文件
          </div>
          <div ref={mentionListRef} className="thin-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
            {mentionResults.map((entry, idx) => {
              const active = idx === mentionIndex
              return (
                <button
                  key={entry.relativePath}
                  type="button"
                  data-active={active ? 'true' : undefined}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    insertMentionFile(entry)
                  }}
                  className={cn(
                    'flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-xs transition-[background-color] duration-100',
                    active
                      ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                  )}
                >
                  <FileTypeIcon name={entry.name} className="size-3.5 shrink-0" />
                  <span className="font-medium">{entry.name}</span>
                  {entry.directory && (
                    <span className="truncate text-[var(--text-tertiary)]">{entry.directory}</span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Fixed-height / Slash Commands & Skills popup (CLI commands + Local/Project Skills + Workbench) */}
      {slashQuery !== null && (
        <div className="absolute right-4 bottom-full left-4 z-40 mb-2 flex h-[312px] flex-col overflow-hidden rounded-2xl bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)] backdrop-blur-xl">
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-whisper)] px-4 py-2 text-[11px] text-[var(--text-tertiary)]">
            <span className="font-medium">
              {PROVIDER_DISPLAY_NAMES[provider]} 指令与技能（{filteredSlash.length}）
            </span>
            <span>↑↓ 选择 · Enter 插入</span>
          </div>

          <div ref={slashListRef} className="thin-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
            {filteredSlash.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-[var(--text-tertiary)]">
                未找到匹配的技能或指令
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {filteredSlash.map((item, idx) => {
                  const active = idx === slashIndex
                  const sourceTag = SOURCE_LABELS[item.source]
                  return (
                    <button
                      key={`${item.category}:${item.name}`}
                      type="button"
                      data-active={active ? 'true' : undefined}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        selectSlashCommand(item)
                      }}
                      onMouseEnter={() => setSlashIndex(idx)}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-[background-color] duration-100',
                        active
                          ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                      )}
                    >
                      {item.name === 'do' ? (
                        <Zap className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : item.name === 'team' ? (
                        <Users className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
                      ) : item.name === 'fork' ? (
                        <GitFork className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                      ) : item.name === 'clear' ? (
                        <Eraser className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                      ) : item.name === 'proto' ? (
                        <Palette className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                      ) : item.category === 'skill' ? (
                        <Sparkles className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                      ) : item.category === 'agent' ? (
                        <Terminal className="size-3.5 shrink-0 text-[var(--text-secondary)]" />
                      ) : (
                        <Command className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-medium text-[var(--text-primary)]">
                            /{item.name}
                          </span>
                          {item.inputHint && (
                            <span className="truncate font-mono text-[11px] text-[var(--text-tertiary)]">
                              {item.inputHint}
                            </span>
                          )}
                        </div>
                        {item.description && (
                          <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                            {item.description}
                          </div>
                        )}
                      </div>

                      {sourceTag && (
                        <span className="shrink-0 rounded-md bg-[var(--surface-pill)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                          {sourceTag}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {isChat && queue && queue.length > 0 && (
        <FollowUpQueue
          key={activeThreadId}
          messages={queue}
          provider={provider}
          running={isRunning}
          permissionMode={permissionMode}
          compact={compact}
        />
      )}

      {/* Authentic ChatGPT Elevated Floating Composer */}
      <div
        onPasteCapture={(e) => {
          if (e.defaultPrevented) return
          if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
            return
          }
          const pastedText = e.clipboardData?.getData('text/plain') ?? ''
          const files = Array.from(e.clipboardData?.files ?? [])
          const eventPaths = extractEventFilePaths(files)
          const hasImageFile = files.some((f) => f.type.startsWith('image/'))
          const key = draftKeyRef.current

          const isMacPlatform = platform === 'darwin'
          const pasteOptions = { isMac: isMacPlatform }

          if (
            eventPaths.length > 0 &&
            shouldTreatPasteAsCopiedFiles(pastedText, eventPaths, pasteOptions)
          ) {
            e.preventDefault()
            void (async () => {
              const nativePaths =
                (await window.workbenchApi?.readClipboardCopiedFiles?.().catch(() => [])) ?? []
              const finalPaths =
                nativePaths.length > 0 &&
                (nativePaths.length >= eventPaths.length ||
                  shouldTreatPasteAsCopiedFiles(pastedText, nativePaths, pasteOptions))
                  ? nativePaths
                  : eventPaths
              await handleLocalFilePaths(finalPaths, key)
            })()
            return
          }

          if (files.length === 0 && pastedText === '') {
            void (async () => {
              const nativePaths =
                (await window.workbenchApi?.readClipboardCopiedFiles?.().catch(() => [])) ?? []
              if (nativePaths.length > 0) {
                await handleLocalFilePaths(nativePaths, key)
                return
              }
              const nativeImage =
                (await window.workbenchApi?.readClipboardImage?.().catch(() => null)) ?? null
              if (nativeImage) {
                const prev =
                  useWorkbenchStore.getState().composerDraftsByKey[key]?.attachments ?? []
                setComposerDraftAttachments(key, mergeUniqueAttachments(prev, [nativeImage]))
              }
            })()
            return
          }

          if (hasImageFile && eventPaths.length === 0) {
            e.preventDefault()
            void (async () => {
              const nativePaths =
                (await window.workbenchApi?.readClipboardCopiedFiles?.().catch(() => [])) ?? []
              if (
                nativePaths.length > 0 &&
                shouldTreatPasteAsCopiedFiles(pastedText, nativePaths, pasteOptions) &&
                (pastedText.trim() !== '' || nativePaths.some((p) => !isRasterImagePath(p)))
              ) {
                await handleLocalFilePaths(nativePaths, key)
              } else {
                await handleFilesSelected(files)
              }
            })()
            return
          }

          if (pastedText !== '' && looksLikePossibleCopiedFileLabels(pastedText)) {
            e.preventDefault()
            void (async () => {
              const nativePaths =
                (await window.workbenchApi?.readClipboardCopiedFiles?.().catch(() => [])) ?? []
              if (
                nativePaths.length > 0 &&
                shouldTreatPasteAsCopiedFiles(pastedText, nativePaths, pasteOptions)
              ) {
                await handleLocalFilePaths(nativePaths, key)
              } else {
                insertPastedPlainText(pastedText)
              }
            })()
            return
          }

          if (pastedText && editor) {
            const currentText = serializeComposerDocToText(editor.state.doc).trim()
            if (!currentText) {
              const parsed = parsePlainTextToComposerContent(
                pastedText,
                keyStateRef.current.knownCommandCategories
              )
              if (hasComposerTokens(parsed)) {
                e.preventDefault()
                editor.commands.setContent(parsed, { emitUpdate: true })
                editor.commands.focus('end')
              }
            }
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault()
          dragDepthRef.current += 1
          setIsDraggingFiles(true)
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => {
          e.preventDefault()
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
          if (dragDepthRef.current === 0) {
            setIsDraggingFiles(false)
          }
        }}
        onDrop={(e) => {
          e.preventDefault()
          dragDepthRef.current = 0
          setIsDraggingFiles(false)
          if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
            void handleFilesSelected(e.dataTransfer.files)
          }
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            editor?.commands.focus()
          }
        }}
        className={cn(
          'relative flex flex-col rounded-[26px] border bg-[var(--surface-composer)] shadow-[var(--shadow-composer)] transition-[border-color,box-shadow] duration-180 focus-within:border-[var(--border-composer-focus)] focus-within:shadow-[var(--shadow-composer-focus)]',
          isDraggingFiles
            ? 'border-[var(--primary-bg)] ring-2 ring-[var(--focus-ring)]'
            : 'border-[var(--border-composer)]'
        )}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[25px] bg-[var(--surface-composer)]/90 text-xs font-medium text-[var(--text-primary)] backdrop-blur-xs">
            松开以添加文件或图片附件
          </div>
        )}

        {/* Attachment strip inside top of composer */}
        {attachments.length > 0 && (
          <div
            className={cn(
              'thin-scroll flex items-center gap-2 overflow-x-auto border-b border-[var(--border-whisper)]',
              compact ? 'px-3 pt-2.5 pb-2' : 'px-3.5 pt-3 pb-2.5'
            )}
          >
            {attachments.map((att) => {
              if (att.kind === 'image' && att.base64) {
                const dataSrc = `data:${att.mimeType};base64,${att.base64}`
                const sizeText = formatAttachmentBytes(att.sizeBytes)
                const tooltipText = sizeText ? `${att.name} · ${sizeText}` : att.name
                return (
                  <div key={att.id} className="group relative shrink-0">
                    <Tooltip content={tooltipText}>
                      <button
                        type="button"
                        aria-label={`预览图片 ${att.name}`}
                        onClick={() => setPreviewImage({ src: dataSrc, name: att.name })}
                        className="block size-14 cursor-zoom-in overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-pill)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <img
                          src={dataSrc}
                          alt={att.name}
                          className="size-full object-cover transition-opacity duration-150 group-hover:opacity-92"
                        />
                      </button>
                    </Tooltip>
                    <button
                      type="button"
                      aria-label="移除图片"
                      onClick={(e) => {
                        e.stopPropagation()
                        setComposerDraftAttachments(
                          draftKey,
                          attachments.filter((item) => item.id !== att.id)
                        )
                      }}
                      className="absolute top-1 right-1 inline-flex size-[18px] cursor-pointer items-center justify-center rounded-full bg-black/60 text-white opacity-0 backdrop-blur-xs transition-opacity duration-120 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-black/80 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <X className="size-2.5 stroke-[2.4]" />
                    </button>
                  </div>
                )
              }

              const sizeText = formatAttachmentBytes(att.sizeBytes)
              const tooltipText = sizeText
                ? `${att.path ?? att.name} · ${sizeText}`
                : (att.path ?? att.name)
              return (
                <Tooltip key={att.id} content={tooltipText}>
                  <div className="group relative flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--surface-pill)] py-1 pr-1.5 pl-2 text-xs text-[var(--text-primary)]">
                    {att.mimeType === 'inode/directory' ? (
                      <FolderIcon name={att.name} className="size-3.5 shrink-0" />
                    ) : (
                      <FileTypeIcon name={att.name} className="size-3.5 shrink-0" />
                    )}
                    <span className="max-w-[140px] truncate">{att.name}</span>
                    <button
                      type="button"
                      aria-label="移除附件"
                      onClick={() =>
                        setComposerDraftAttachments(
                          draftKey,
                          attachments.filter((item) => item.id !== att.id)
                        )
                      }
                      className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </Tooltip>
              )
            })}
          </div>
        )}

        {/* Misplaced workbench workflow command warning strip */}
        {misplacedCommand && (
          <div
            role="status"
            className={cn(
              'flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-whisper)]',
              isMisplacedSubmitBlocked
                ? 'bg-amber-500/[0.10] dark:bg-amber-500/[0.16]'
                : 'bg-amber-500/[0.06] dark:bg-amber-500/[0.11]',
              compact ? 'px-3.5 py-1.5' : 'px-4 py-1.5'
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="truncate">
                <code className="font-mono font-medium">/{misplacedCommand.command}</code>{' '}
                需放在句首才会建卡并触发工作流
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handlePromoteMisplacedCommand(isMisplacedSubmitBlocked)}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-active)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <CornerUpLeft className="size-3" />
                {isMisplacedSubmitBlocked ? '移到句首并执行' : '移到句首'}
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void handleSubmit(undefined, { allowMisplacedCommand: true })}
                className="inline-flex h-6 cursor-pointer items-center rounded-md px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                按普通消息发送
              </button>
            </div>
          </div>
        )}

        {/* Quick flag helper strip when leading slash command supports mode flags */}
        {activeWorkflowMeta && (
          <div
            className={cn(
              'thin-scroll -mx-1 flex items-center gap-1.5 overflow-x-auto border-b border-[var(--border-whisper)]',
              compact ? 'px-4 py-1.5' : 'px-5 py-1.5'
            )}
          >
            <span className="shrink-0 text-[10.5px] text-[var(--text-tertiary)]">
              参数快捷切换:
            </span>
            {activeWorkflowMeta.options.map((opt) => {
              const active = activeWorkflowMeta.activeFlags.has(opt.flag)
              return (
                <button
                  key={opt.flag}
                  type="button"
                  aria-pressed={active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (!editor) return
                    const currentPlain = serializeComposerDocToText(editor.state.doc)
                    const nextPlain = toggleWorkflowFlagInPlainText(
                      currentPlain,
                      activeWorkflowMeta.command,
                      opt.flag
                    )
                    editor.commands.setContent(
                      parsePlainTextToComposerContent(
                        nextPlain,
                        keyStateRef.current.knownCommandCategories
                      ),
                      { emitUpdate: true }
                    )
                    editor.commands.focus('end')
                  }}
                  className={cn(
                    'shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    active
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        )}

        {/* Rich editor body (16px horizontal rhythm matching ChatGPT) */}
        <div
          className={cn(
            'grid cursor-text',
            compact ? 'px-3.5 pt-2.5 pb-1' : 'px-4 pt-3.5 pb-1.5'
          )}
          onClick={() => editor?.commands.focus()}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onBlur={() => setIsComposing(false)}
        >
          <EditorContent editor={editor} className="col-start-1 row-start-1 min-w-0" />
          {overlayState.kind === 'suggestion' ? (
            <div
              className={cn(
                'pointer-events-none col-start-1 row-start-1 flex min-w-0 items-start justify-between gap-2 select-none',
                compact ? 'text-[14px] leading-[1.5]' : 'text-[15px] leading-[1.55]'
              )}
            >
              <span
                aria-hidden="true"
                className="line-clamp-2 min-w-0 flex-1 text-[var(--text-tertiary)]"
              >
                {overlayState.text}
              </span>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation()
                  acceptPromptSuggestion()
                }}
                className="pointer-events-auto mt-0.5 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[var(--surface-pill)] px-1.5 font-mono text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                Tab 填入
              </button>
            </div>
          ) : overlayState.kind === 'placeholder' ? (
            <div
              aria-hidden="true"
              className={cn(
                'pointer-events-none col-start-1 row-start-1 min-w-0 truncate text-[var(--text-tertiary)] select-none',
                compact ? 'text-[14px] leading-[1.5]' : 'text-[15px] leading-[1.55]'
              )}
            >
              {overlayState.text}
            </div>
          ) : null}
        </div>

        {/* Bottom action bar inside composer (+ button optically aligned with 16px text edge) */}
        <div
          className={cn(
            '@container flex items-center justify-between gap-2',
            compact ? 'px-2 pt-1 pb-2' : 'px-2.5 pt-1.5 pb-2.5'
          )}
        >
          <div className="flex min-w-0 items-center gap-0.5">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  void handleFilesSelected(e.target.files)
                  e.target.value = ''
                }
              }}
            />

            <DropdownMenu
              open={plusMenuOpen}
              onOpenChange={setPlusMenuOpen}
              onOpenChangeComplete={handlePlusMenuOpenChangeComplete}
            >
              <Tooltip content="添加附件、引用文件或技能">
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label="添加附件与工具"
                      className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[popup-open]:bg-[var(--surface-hover)] data-[popup-open]:text-[var(--text-primary)]"
                    >
                      <Plus className="size-[18px] stroke-[1.9]" />
                    </button>
                  }
                />
              </Tooltip>
              <DropdownMenuContent side="top" align="start" sideOffset={10} className="w-[216px]">
                <DropdownMenuItem
                  onClick={() => {
                    fileInputRef.current?.click()
                  }}
                >
                  <Paperclip className="size-4 text-[var(--text-secondary)]" />
                  <span>添加文件或图片</span>
                </DropdownMenuItem>
                {activeProject && (
                  <DropdownMenuItem
                    onClick={() => {
                      pendingMenuActionRef.current = 'mention'
                    }}
                  >
                    <AtSign className="size-4 text-[var(--text-secondary)]" />
                    <span className="flex-1">引用工程文件</span>
                    <span className="font-mono text-[11px] text-[var(--text-tertiary)]">@</span>
                  </DropdownMenuItem>
                )}
                {prototypeExtEnabled && (
                  <DropdownMenuItem onClick={() => void handleOpenNewPrototype()}>
                    <Palette className="size-4 text-[var(--text-secondary)]" />
                    <span className="flex-1">新建原型设计</span>
                    <span className="font-mono text-[11px] text-[var(--text-tertiary)]">/proto</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    pendingMenuActionRef.current = 'slash'
                  }}
                >
                  <Sparkles className="size-4 text-[var(--text-secondary)]" />
                  <span className="flex-1">技能与斜杠指令</span>
                  <span className="font-mono text-[11px] text-[var(--text-tertiary)]">/</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <ModelPickerPopover
              provider={provider}
              modelId={modelId}
              effort={effort}
              compact={compact}
              disabled={isRunning}
              openExternal={modelPickerOpen}
              onOpenExternalChange={setModelPickerOpen}
              onChange={(next) => {
                void updateActiveSelection(next)
                if (next.provider !== provider && activeTurns.length > 0) {
                  const providerLabel = PROVIDER_DISPLAY_NAMES[next.provider] ?? next.provider
                  showToast(`已切换至 ${providerLabel}，下条消息将自动携带当前对话上下文`, 'info')
                }
              }}
            />

            {!isRunning && showEffortPill && effort && activeModelObj && (
              <Popover>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-[var(--text-secondary)] transition-[background-color,color] duration-140 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <SlidersHorizontal className="size-3.5 text-[var(--text-tertiary)]" />
                      <span>{EFFORT_SHORT_LABELS[effort]}</span>
                      <ChevronDown className="size-3 text-[var(--text-tertiary)]" />
                    </button>
                  }
                />
                <PopoverContent side="top" align="start" sideOffset={10} className="w-[264px] p-3.5">
                  <EffortSlider
                    value={effort}
                    options={activeModelObj.efforts}
                    onChange={(nextEffort) => {
                      void updateActiveSelection({
                        provider,
                        modelId: activeModelObj.id,
                        effort: nextEffort
                      })
                    }}
                  />
                </PopoverContent>
              </Popover>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <PermissionModePicker
              value={permissionMode}
              provider={provider}
              hasProject={Boolean(activeProject)}
              compact={compact}
              align="end"
              disabled={isRunning}
              onChange={(next) => {
                void updateActivePermissionMode(next)
                if (next === 'full_access') {
                  showToast('已切换为「全部权限」（仅当前对话生效）', 'info')
                }
              }}
            />

            {settings.showContextUsage && (
              <ContextUsageBadge
                summary={contextUsageSummary}
                compact={compact || isRunning}
                isRunning={isRunning}
                supportsCompact={supportsCompact}
                onClearContext={handleClearContext}
                onCompactContext={handleCompactContext}
              />
            )}

            {canFollowUp && hasDraft && (
              <FollowUpSend
                provider={provider}
                disabled={submitting}
                onSend={(mode) => void handleSubmit(mode)}
              />
            )}
            {isRunning && isForkDraft && (
              <Tooltip content="从最近的回复新建对话分支">
                <button
                  type="button"
                  aria-label="新建对话分支"
                  disabled={!canSend}
                  onClick={() => void handleFork()}
                  className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-pill)] text-[var(--text-primary)] disabled:opacity-50"
                >
                  <GitFork className="size-4" />
                </button>
              </Tooltip>
            )}
            {isRunning ? (
              <Tooltip content="停止生成（Esc）">
                <button
                  type="button"
                  aria-label="停止生成"
                  onClick={() => void stopActiveTurn()}
                  className={cn(
                    'inline-flex size-8 cursor-pointer items-center justify-center rounded-full transition-[opacity,transform] duration-150 hover:opacity-85 active:scale-95',
                    canFollowUp && hasDraft
                      ? 'bg-[var(--surface-pill)] text-[var(--text-primary)]'
                      : 'bg-[var(--primary-bg)] text-[var(--primary-fg)]'
                  )}
                >
                  <Square className="size-3 rounded-[2px] fill-current" />
                </button>
              </Tooltip>
            ) : (
              <Tooltip content={`发送（${sendKeys.primary}）`}>
                <button
                  type="button"
                  aria-label="发送消息"
                  disabled={!canSend}
                  onClick={() => void handleSubmit()}
                  className={cn(
                    'inline-flex size-8 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150',
                    canSend
                      ? 'cursor-pointer bg-[var(--primary-bg)] text-[var(--primary-fg)] hover:opacity-88 active:scale-95'
                      : 'cursor-not-allowed bg-[var(--composer-disabled-bg)] text-[var(--composer-disabled-fg)]'
                  )}
                >
                  <ArrowUp className="size-[17px] stroke-[2.25]" />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>

      {/* Whisper-quiet ChatGPT micro-caption underneath the floating pill */}
      {!compact && !centered && (
        <p className="mt-2 select-none text-center text-[11px] text-[var(--text-tertiary)]">
          {captionHint}
        </p>
      )}

      <ImageLightbox
        open={previewImage !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewImage(null)
        }}
        src={previewImage?.src ?? null}
        alt={previewImage?.name}
        title={previewImage?.name}
      />
    </div>
  )
}
