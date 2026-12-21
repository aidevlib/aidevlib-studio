import { describe, expect, it } from 'vitest'
import { looksLikeImplementationPlan, scoreImplementationPlan } from '../plan-detection'

describe('T10.1 scoreImplementationPlan & looksLikeImplementationPlan (S10, AC-22)', () => {
  it('always recognizes replies with native plan items regardless of prose length', () => {
    const res = scoreImplementationPlan('计划已生成，请查看上方卡片。', { hasNativePlan: true })
    expect(res.isPlan).toBe(true)
    expect(res.hasNativePlan).toBe(true)
    expect(looksLikeImplementationPlan('', { hasNativePlan: true })).toBe(true)
  })

  it.each([
    [
      'Chinese structured plan with heading + checkboxes + files',
      [
        '# 订单导出实施计划',
        '## 实施步骤',
        '- [ ] 在 `src/main/export.ts` 实现异步导出队列',
        '- [ ] 在 `src/renderer/ExportButton.tsx` 增加按钮与进度状态'
      ].join('\n'),
      true
    ],
    [
      'English Implementation Plan with heading + checkboxes + files',
      [
        '## Implementation Plan',
        '- [ ] Add retry guard in `src/adapters/codex.ts`',
        '- [ ] Update store handler in `src/store/chat-store.ts`'
      ].join('\n'),
      true
    ],
    [
      'Plan heading + >=3 numbered steps without checkboxes (+2 +1 = 3)',
      [
        '## 改造方案',
        '1. 调整状态机定义并补全边界枚举',
        '2. 接入异步落盘和防重逻辑',
        '3. 更新看板状态映射与回归单测'
      ].join('\n'),
      true
    ],
    [
      'English Action Plan + >=2 file paths (+2 +1 = 3)',
      [
        '### Action Plan',
        'Update `studio/src/shared/plan-detection.ts` and `studio/src/renderer/src/components/chat/ChatStage.tsx` to expose both entry buttons.'
      ].join('\n'),
      true
    ],
    [
      'Checkboxes >=2 + file paths >=2 without plan heading (+2 +1 = 3)',
      [
        '接下来按下面两项落地：',
        '- [ ] 修改 `src/server/auth.ts` 校验 refresh token',
        '- [ ] 修改 `src/client/login.tsx` 处理过期跳转'
      ].join('\n'),
      true
    ],
    [
      'Checkboxes >=2 + numbered steps >=3 without heading (+2 +1 = 3)',
      [
        '整体拆分如下：',
        '- [ ] 补齐服务端校验',
        '- [ ] 补齐前端提示',
        '1. 先改共享类型定义',
        '2. 再改核心逻辑与回调',
        '3. 最后运行完整冒烟验证'
      ].join('\n'),
      true
    ],
    [
      'Explanatory reply starting with "你可以" + numbered steps (-2 +1 = -1)',
      [
        '你可以按以下方式排查这个问题：',
        '1. 先检查网络代理配置',
        '2. 清理本地构建缓存目录',
        '3. 重新启动开发服务器观察日志'
      ].join('\n'),
      false
    ],
    [
      'Advisory reply starting with "建议你" + 2 file paths + 3 numbered steps (-2 +1 +1 = 0)',
      [
        '建议你先检查这两个文件再决定是否改动：',
        '1. 打开 `src/main/index.ts` 查看注入顺序',
        '2. 打开 `src/main/ipc.ts` 确认通道名一致',
        '3. 确认环境变量中 Node 版本为 24'
      ].join('\n'),
      false
    ],
    [
      'Question opening with Chinese question mark + 2 checkboxes + 2 files (-2 +2 +1 = 1)',
      [
        '是否需要我帮你一起修改以下两处？',
        '- [ ] `src/a.ts` 的超时时间',
        '- [ ] `src/b.ts` 的重试次数'
      ].join('\n'),
      false
    ],
    [
      'English advisory opening "You can" + numbered steps (-2 +1 = -1)',
      [
        'You can verify the setup by running these commands:',
        '1. Run `pnpm typecheck`',
        '2. Run `pnpm lint`',
        '3. Run `pnpm test`'
      ].join('\n'),
      false
    ],
    [
      'English question opening "Would you like" + checkboxes (-2 +2 = 0)',
      [
        'Would you like me to proceed with these changes?',
        '- [ ] Rename `oldHelper.ts`',
        '- [ ] Clean up unused imports'
      ].join('\n'),
      false
    ],
    [
      'Plain technical explanation with generic heading and 2 files (score 1)',
      [
        '## 原理解释',
        '`src/main/engine.ts` 负责派发事件，`src/renderer/store.ts` 负责按 key 订阅更新。'
      ].join('\n'),
      false
    ],
    [
      'General Q&A list with 3 numbered points (score 1)',
      [
        '常见前端状态管理方案对比：',
        '1. Zustand 轻量且支持细粒度选择器',
        '2. Redux Toolkit 生态完善适合大型应用',
        '3. Jotai 偏向原子化组合'
      ].join('\n'),
      false
    ],
    [
      'Plan heading with only 1 checkbox and no paths/steps (score 2 < 3)',
      ['## 实施步骤', '- [ ] 调整一下按钮颜色'].join('\n'),
      false
    ]
  ])('%s -> %s', (_label, markdown, expected) => {
    expect(looksLikeImplementationPlan(markdown)).toBe(expected)
  })
})
