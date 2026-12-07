import { cn } from "@/lib/cn";

type FolderBadgeKind =
  | "src"
  | "config"
  | "docs"
  | "components"
  | "pages"
  | "test"
  | "assets"
  | "scripts"
  | "lib"
  | "styles"
  | "db"
  | "store"
  | "types"
  | "git"
  | "error";

const FOLDER_BADGE_MAP: Record<string, FolderBadgeKind> = {
  // Source
  src: "src",
  source: "src",
  sources: "src",
  main: "src",

  // Config
  config: "config",
  configs: "config",
  conf: "config",
  settings: "config",
  ".vscode": "config",
  ".idea": "config",
  ".github": "config",
  ".husky": "config",
  ".cursor": "config",

  // Docs
  docs: "docs",
  doc: "docs",
  documentation: "docs",
  guides: "docs",
  wiki: "docs",
  specs: "docs",
  plans: "docs",

  // Components / UI
  components: "components",
  component: "components",
  ui: "components",
  widgets: "components",
  views: "components",
  layouts: "components",

  // Pages / Routes / API
  pages: "pages",
  routes: "pages",
  router: "pages",
  app: "pages",
  apps: "pages",
  api: "pages",
  controllers: "pages",
  controller: "pages",
  server: "pages",
  web: "pages",

  // Tests
  test: "test",
  tests: "test",
  __tests__: "test",
  spec: "test",
  e2e: "test",
  fixtures: "test",
  mocks: "test",

  // Assets / Media
  assets: "assets",
  public: "assets",
  static: "assets",
  images: "assets",
  img: "assets",
  media: "assets",
  icons: "assets",
  fonts: "assets",

  // Scripts / CLI
  scripts: "scripts",
  script: "scripts",
  bin: "scripts",
  cli: "scripts",
  tools: "scripts",

  // Lib / Packages / Modules / Framework
  lib: "lib",
  libs: "lib",
  utils: "lib",
  util: "lib",
  shared: "lib",
  common: "lib",
  core: "lib",
  packages: "lib",
  modules: "lib",
  framework: "lib",
  plugins: "lib",

  // Styles
  styles: "styles",
  style: "styles",
  css: "styles",
  themes: "styles",

  // Database / Data
  db: "db",
  database: "db",
  drizzle: "db",
  prisma: "db",
  migrations: "db",
  sql: "db",
  data: "db",

  // Store / State / Services / Hooks
  store: "store",
  stores: "store",
  state: "store",
  hooks: "store",
  services: "store",
  service: "store",
  realtime: "store",
  mcp: "store",

  // Types / Models / Schemas / SPI
  types: "types",
  typings: "types",
  interfaces: "types",
  models: "types",
  model: "types",
  schemas: "types",
  schema: "types",
  spi: "types",

  // Git
  ".git": "git",

  // Error
  error: "error",
  errors: "error",
};

function resolveFolderBadge(name: string): FolderBadgeKind | null {
  const lower = name.toLowerCase();
  if (FOLDER_BADGE_MAP[lower]) return FOLDER_BADGE_MAP[lower];
  if (lower.endsWith("-config") || lower.endsWith("_config")) return "config";
  if (lower.endsWith("-test") || lower.endsWith("-tests")) return "test";
  if (lower.endsWith("-common") || lower.endsWith("-core")) return "lib";
  return null;
}

function FolderCornerBadge({ kind }: { kind: FolderBadgeKind }) {
  switch (kind) {
    case "src":
      // 橙色 </> 微徽标
      return (
        <g stroke="#ea580c" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M9.6 10.6 8.3 12l1.3 1.4" />
          <path d="M13.6 10.6 14.9 12l-1.3 1.4" />
          <path d="M12.1 10.1 11.1 13.9" />
        </g>
      );
    case "config":
      // 蓝色齿轮微徽标
      return (
        <g fill="#2563eb" className="dark:fill-sky-400">
          <circle cx="12.2" cy="12" r="2.2" fill="none" stroke="currentColor" className="text-blue-600 dark:text-sky-400" strokeWidth="1.2" />
          <circle cx="12.2" cy="12" r="0.85" />
          <path
            d="M12.2 8.9v1M12.2 14.1v1M9.1 12h1M14.3 12h1M10 9.8l.7.7M13.7 13.5l.7.7M14.4 9.8l-.7.7M10.7 13.5l-.7.7"
            stroke="currentColor"
            className="text-blue-600 dark:text-sky-400"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        </g>
      );
    case "docs":
      // 靛蓝文档微徽标
      return (
        <g>
          <rect x="9.4" y="9.1" width="5.2" height="5.6" rx="1" className="fill-indigo-500/15 stroke-indigo-600 dark:stroke-indigo-400" strokeWidth="1.15" />
          <path d="M10.7 11.1h2.6M10.7 12.8h1.8" className="stroke-indigo-600 dark:stroke-indigo-400" strokeWidth="1.1" strokeLinecap="round" />
        </g>
      );
    case "components":
      // 紫色组件四格微徽标
      return (
        <g className="fill-violet-600 dark:fill-violet-400">
          <rect x="9.4" y="9.3" width="2.2" height="2.2" rx="0.5" />
          <rect x="12.4" y="9.3" width="2.2" height="2.2" rx="0.5" />
          <rect x="9.4" y="12.3" width="2.2" height="2.2" rx="0.5" />
          <rect x="12.4" y="12.3" width="2.2" height="2.2" rx="0.5" opacity="0.6" />
        </g>
      );
    case "pages":
      // 翠绿页面/路由窗口微徽标
      return (
        <g>
          <rect x="9.2" y="9.4" width="5.6" height="5" rx="1" className="fill-emerald-500/15 stroke-emerald-600 dark:stroke-emerald-400" strokeWidth="1.15" />
          <path d="M9.4 11.2h5.2" className="stroke-emerald-600 dark:stroke-emerald-400" strokeWidth="1" />
        </g>
      );
    case "test":
      // 绿色对勾微徽标
      return (
        <g>
          <circle cx="12.1" cy="12" r="2.9" className="fill-emerald-500/15 stroke-emerald-600 dark:stroke-emerald-400" strokeWidth="1.15" />
          <path d="m10.8 12 0.9 0.9 1.8-1.9" fill="none" className="stroke-emerald-600 dark:stroke-emerald-400" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "assets":
      // 粉色图片微徽标
      return (
        <g>
          <rect x="9.2" y="9.4" width="5.6" height="5" rx="1" className="fill-pink-500/15 stroke-pink-600 dark:stroke-pink-400" strokeWidth="1.15" />
          <path d="m10.2 13.5 1.3-1.4 0.9 0.8 1.2-1.2 0.8 1.8" fill="none" className="stroke-pink-600 dark:stroke-pink-400" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "scripts":
      // 青色终端微徽标
      return (
        <g>
          <rect x="9.2" y="9.4" width="5.6" height="5" rx="1" className="fill-teal-500/15 stroke-teal-600 dark:stroke-teal-400" strokeWidth="1.15" />
          <path d="m10.5 11.1 1.1 0.9-1.1 0.9M12.3 13h1.3" fill="none" className="stroke-teal-600 dark:stroke-teal-400" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "lib":
      // 蓝青色模块包微徽标
      return (
        <g>
          <path
            d="M12.1 9.1 14.8 10.5v2.9L12.1 14.8 9.4 13.4v-2.9Z"
            className="fill-sky-500/15 stroke-sky-600 dark:stroke-sky-400"
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
          <path d="M9.6 10.6 12.1 12l2.5-1.4M12.1 12v2.6" fill="none" className="stroke-sky-600 dark:stroke-sky-400" strokeWidth="1" />
        </g>
      );
    case "styles":
      // 紫红样式微徽标
      return (
        <g>
          <circle cx="12.1" cy="12" r="2.7" className="fill-fuchsia-500/15 stroke-fuchsia-600 dark:stroke-fuchsia-400" strokeWidth="1.15" />
          <circle cx="11.4" cy="11.5" r="0.65" className="fill-fuchsia-600 dark:fill-fuchsia-400" />
          <circle cx="13" cy="12.3" r="0.65" className="fill-fuchsia-600 dark:fill-fuchsia-400" />
        </g>
      );
    case "db":
      // 青蓝数据库圆柱微徽标
      return (
        <g className="stroke-cyan-600 dark:stroke-cyan-400" fill="none" strokeWidth="1.15">
          <ellipse cx="12.1" cy="10.2" rx="2.4" ry="1" className="fill-cyan-500/15" />
          <path d="M9.7 10.2v3.3c0 .55 1.07 1 2.4 1s2.4-.45 2.4-1v-3.3" />
          <path d="M9.7 11.9c0 .55 1.07 1 2.4 1s2.4-.45 2.4-1" strokeWidth="0.95" />
        </g>
      );
    case "store":
      // 琥珀闪电/状态微徽标
      return (
        <path
          d="M12.7 9 9.8 12.2h2l-.5 2.7 2.9-3.2h-2Z"
          className="fill-amber-500/20 stroke-amber-600 dark:stroke-amber-400"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
      );
    case "types":
      // 天蓝 T 类型微徽标
      return (
        <g>
          <rect x="9.3" y="9.3" width="5.4" height="5.4" rx="1.1" className="fill-sky-500/15 stroke-sky-600 dark:stroke-sky-400" strokeWidth="1.1" />
          <path d="M10.7 10.9h2.6M12 10.9v2.6" className="stroke-sky-600 dark:stroke-sky-400" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      );
    case "git":
      // 橙红 Git 分支微徽标
      return (
        <g className="stroke-orange-600 dark:stroke-orange-400" fill="none" strokeWidth="1.15" strokeLinecap="round">
          <circle cx="10.6" cy="10.4" r="0.85" className="fill-orange-600 dark:fill-orange-400" stroke="none" />
          <circle cx="10.6" cy="13.8" r="0.85" className="fill-orange-600 dark:fill-orange-400" stroke="none" />
          <circle cx="13.7" cy="11.7" r="0.85" className="fill-orange-600 dark:fill-orange-400" stroke="none" />
          <path d="M10.6 10.4v3.4M10.6 12.8c1.8 0 3.1-.2 3.1-1.1" />
        </g>
      );
    case "error":
      // 玫红警示微徽标
      return (
        <g>
          <circle cx="12.1" cy="12" r="2.7" className="fill-rose-500/15 stroke-rose-600 dark:stroke-rose-400" strokeWidth="1.15" />
          <path d="M12.1 10.7v1.5" className="stroke-rose-600 dark:stroke-rose-400" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="12.1" cy="13.4" r="0.6" className="fill-rose-600 dark:fill-rose-400" />
        </g>
      );
  }
}

/**
 * 语义化文件夹图标：
 * - 极简灰阶线框，克制不抢眼
 * - 展开态采用清晰的开口折页轮廓 + 轻微对比度提升（无须额外 chevron 箭头即可分辨展开/收起）
 * - 常见语义目录（src / config / docs / components / pages / test 等）叠加精致彩色微徽标
 */
export function FolderIcon({
  name,
  open = false,
  className,
}: {
  name: string;
  open?: boolean;
  className?: string;
}) {
  const badge = resolveFolderBadge(name);

  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0 transition-colors",
        open ? "text-foreground/72" : "text-muted-foreground/82",
        className
      )}
    >
      {open ? (
        <>
          {/* 展开态：后背板 + 微倾斜前折页 */}
          <path
            d="M1.8 5V3.7c0-.66.54-1.2 1.2-1.2h2.85c.36 0 .7.16.92.44l.66.82c.16.2.4.32.66.32H13c.66 0 1.2.54 1.2 1.2v1.05"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {badge ? (
            <path
              d="M7.6 13.1H3.1c-.62 0-1.15-.44-1.26-1.05L1.25 7.4c-.11-.64.38-1.22 1.03-1.22h11.44c.65 0 1.14.58 1.03 1.22l-.18 1.05"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <path
              d="M13.65 13.1H3.1c-.62 0-1.15-.44-1.26-1.05L1.25 7.4c-.11-.64.38-1.22 1.03-1.22h11.44c.65 0 1.14.58 1.03 1.22l-.84 4.65c-.11.61-.64 1.05-1.26 1.05Z"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="fill-foreground/[0.04]"
            />
          )}
        </>
      ) : badge ? (
        // 收起态（右下角留白给微徽标，防止线条重叠）
        <path
          d="M7.6 13H3c-.66 0-1.2-.54-1.2-1.2V4c0-.66.54-1.2 1.2-1.2h2.9c.36 0 .7.16.92.44l.66.82c.16.2.4.32.66.32H13c.66 0 1.2.54 1.2 1.2v2.45"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        // 收起态（完整线框）
        <path
          d="M13 13H3c-.66 0-1.2-.54-1.2-1.2V4c0-.66.54-1.2 1.2-1.2h2.9c.36 0 .7.16.92.44l.66.82c.16.2.4.32.66.32H13c.66 0 1.2.54 1.2 1.2v6.22c0 .66-.54 1.2-1.2 1.2Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}

      {badge && <FolderCornerBadge kind={badge} />}
    </svg>
  );
}

/** 紧凑字母徽章（用于 TS / JS / Go / Py / C / C+ / C# / Kt 等语言图标） */
function LangBadgeSvg({
  label,
  boxClassName,
  textClassName,
  fontSize = 7.4,
  className,
}: {
  label: string;
  boxClassName: string;
  textClassName: string;
  fontSize?: number;
  className?: string;
}) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0", className)}>
      <rect x="1.5" y="1.75" width="13" height="12.5" rx="2.6" className={boxClassName} strokeWidth="1.15" />
      <text
        x="8"
        y="10.7"
        textAnchor="middle"
        fontSize={fontSize}
        fontWeight="700"
        fontFamily="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Inter', sans-serif"
        letterSpacing="-0.04em"
        className={textClassName}
      >
        {label}
      </text>
    </svg>
  );
}

/** React 原子图标（TSX / JSX） */
function ReactAtomSvg({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0", className)}>
      <circle cx="8" cy="8" r="1.45" fill="currentColor" />
      <ellipse cx="8" cy="8" rx="6.2" ry="2.35" stroke="currentColor" strokeWidth="1.15" />
      <ellipse cx="8" cy="8" rx="6.2" ry="2.35" stroke="currentColor" strokeWidth="1.15" transform="rotate(60 8 8)" />
      <ellipse cx="8" cy="8" rx="6.2" ry="2.35" stroke="currentColor" strokeWidth="1.15" transform="rotate(120 8 8)" />
    </svg>
  );
}

/** Java 咖啡杯图标 */
function JavaCupSvg({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-orange-600 dark:text-orange-400", className)}>
      {/* 蒸汽 */}
      <path d="M6.2 4.9c-.45-.65.45-1.2 0-1.95M8.7 4.7c-.45-.65.45-1.2 0-1.95" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      {/* 杯身 */}
      <path
        d="M3.2 6.8h7.4v3.1c0 1.65-1.35 3-3 3H6.2c-1.65 0-3-1.35-3-3V6.8Z"
        className="fill-orange-500/12"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      {/* 杯柄 */}
      <path d="M10.6 7.4h1.35a1.45 1.45 0 0 1 0 2.9H10.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      {/* 托盘 */}
      <path d="M2.6 14.3h8.8" className="stroke-sky-600 dark:stroke-sky-400" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

/**
 * 精细化的文件类型与编程语言图标：
 * 覆盖 Java / TS / TSX / JS / JSX / Python / Go / Rust / Kotlin / C / C++ / C# / Swift / Ruby / PHP /
 * Vue / Svelte / HTML / CSS / SCSS / JSON / YAML / TOML / SQL / GraphQL / Markdown / Shell / Docker /
 * Git / Lock / SVG / Image / PDF / Archive 等常见研发文件。
 */
export function FileTypeIcon({
  name,
  ext,
  className,
}: {
  name: string;
  ext?: string;
  className?: string;
}) {
  const lower = name.toLowerCase();
  const resolvedExt = (ext ?? (lower.includes(".") ? `.${lower.split(".").pop()}` : "")).toLowerCase();

  // 1. 特殊文件名优先匹配
  if (lower === "dockerfile" || lower.startsWith("dockerfile.") || lower.startsWith("docker-compose") || lower === ".dockerignore") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-sky-600 dark:text-sky-400", className)}>
        <rect x="3" y="6.8" width="2.2" height="2" rx="0.4" stroke="currentColor" strokeWidth="1.1" />
        <rect x="5.9" y="6.8" width="2.2" height="2" rx="0.4" stroke="currentColor" strokeWidth="1.1" />
        <rect x="8.8" y="6.8" width="2.2" height="2" rx="0.4" stroke="currentColor" strokeWidth="1.1" />
        <rect x="5.9" y="4.2" width="2.2" height="2" rx="0.4" stroke="currentColor" strokeWidth="1.1" />
        <path
          d="M1.8 9.2h10.8c.9 0 1.7-.45 2.1-1.15-.3 3.2-2.2 5.2-6 5.2-3.7 0-6.2-1.5-6.9-4.05Z"
          className="fill-sky-500/15"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (lower === ".gitignore" || lower === ".gitattributes" || lower === ".gitmodules") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-orange-600 dark:text-orange-400", className)}>
        <circle cx="5" cy="4.2" r="1.5" stroke="currentColor" strokeWidth="1.25" />
        <circle cx="5" cy="12" r="1.5" stroke="currentColor" strokeWidth="1.25" />
        <circle cx="11.2" cy="7.2" r="1.5" stroke="currentColor" strokeWidth="1.25" />
        <path d="M5 5.7v4.8M5 10.5c0-1.6 1.5-2 4.7-2.2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    );
  }

  if (
    lower.endsWith(".lock") ||
    lower === "pnpm-lock.yaml" ||
    lower === "package-lock.json" ||
    lower === "yarn.lock"
  ) {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground/80", className)}>
        <rect x="3.2" y="7.2" width="9.6" height="6.6" rx="1.5" className="fill-muted/60" stroke="currentColor" strokeWidth="1.25" />
        <path d="M5.4 7.2V5.3a2.6 2.6 0 1 1 5.2 0v1.9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        <circle cx="8" cy="10.4" r="0.9" fill="currentColor" />
      </svg>
    );
  }

  if (lower.startsWith("license")) {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-amber-600 dark:text-amber-400", className)}>
        <path
          d="M8 2.2 13 4.2v3.6c0 3.05-2.1 5.3-5 6.2-2.9-.9-5-3.15-5-6.2V4.2L8 2.2Z"
          className="fill-amber-500/12"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path d="m6.1 8 1.3 1.3 2.6-2.7" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  if (lower === "makefile" || lower === "justfile") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-teal-600 dark:text-teal-400", className)}>
        <rect x="2" y="2.6" width="12" height="10.8" rx="1.8" className="fill-teal-500/10" stroke="currentColor" strokeWidth="1.25" />
        <path d="m4.7 6.3 2 1.7-2 1.7M8.2 10h3" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  if (lower === "package.json") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-emerald-600 dark:text-emerald-400", className)}>
        <path
          d="M8 2.1 13.4 5v6L8 13.9 2.6 11V5L8 2.1Z"
          className="fill-emerald-500/12"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path d="M2.8 5.2 8 8l5.2-2.8M8 8v5.8" stroke="currentColor" strokeWidth="1.15" />
      </svg>
    );
  }

  if (lower.startsWith(".env")) {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-amber-600 dark:text-amber-400", className)}>
        <circle cx="5.6" cy="8.2" r="2.6" className="fill-amber-500/12" stroke="currentColor" strokeWidth="1.25" />
        <path d="M8.2 8.2h5.4M11.6 8.2v2.1M13.5 8.2v1.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    );
  }

  // 2. 编程语言（高识别度专属图标）
  if (lower.endsWith(".d.ts")) {
    return (
      <LangBadgeSvg
        label="TS"
        boxClassName="fill-sky-500/8 stroke-sky-600/80 dark:stroke-sky-400/80"
        textClassName="fill-sky-700 dark:fill-sky-300"
        className={className}
      />
    );
  }
  if (resolvedExt === ".ts" || resolvedExt === ".mts" || resolvedExt === ".cts") {
    return (
      <LangBadgeSvg
        label="TS"
        boxClassName="fill-blue-500/14 stroke-blue-600 dark:stroke-blue-400"
        textClassName="fill-blue-700 dark:fill-blue-300"
        className={className}
      />
    );
  }
  if (resolvedExt === ".tsx") {
    return <ReactAtomSvg className={cn("text-sky-600 dark:text-sky-400", className)} />;
  }
  if (resolvedExt === ".js" || resolvedExt === ".mjs" || resolvedExt === ".cjs") {
    return (
      <LangBadgeSvg
        label="JS"
        boxClassName="fill-amber-500/15 stroke-amber-600 dark:stroke-amber-400"
        textClassName="fill-amber-700 dark:fill-amber-300"
        className={className}
      />
    );
  }
  if (resolvedExt === ".jsx") {
    return <ReactAtomSvg className={cn("text-amber-600 dark:text-amber-400", className)} />;
  }
  if (resolvedExt === ".java") {
    return <JavaCupSvg className={className} />;
  }
  if (resolvedExt === ".kt" || resolvedExt === ".kts") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-violet-600 dark:text-violet-400", className)}>
        <path
          d="M3 2.8h10L8.1 7.9 13 13.2H3V2.8Z"
          className="fill-violet-500/15"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path d="M3 13.2 13 2.8" stroke="currentColor" strokeWidth="1.15" />
      </svg>
    );
  }
  if (resolvedExt === ".py" || resolvedExt === ".pyi" || resolvedExt === ".pyw") {
    return (
      <LangBadgeSvg
        label="Py"
        boxClassName="fill-blue-500/12 stroke-blue-600 dark:stroke-sky-400"
        textClassName="fill-amber-600 dark:fill-amber-300"
        className={className}
      />
    );
  }
  if (resolvedExt === ".go") {
    return (
      <LangBadgeSvg
        label="Go"
        boxClassName="fill-cyan-500/14 stroke-cyan-600 dark:stroke-cyan-400"
        textClassName="fill-cyan-700 dark:fill-cyan-300"
        fontSize={7.1}
        className={className}
      />
    );
  }
  if (resolvedExt === ".rs") {
    return (
      <LangBadgeSvg
        label="Rs"
        boxClassName="fill-orange-600/14 stroke-orange-700 dark:stroke-orange-400"
        textClassName="fill-orange-800 dark:fill-orange-300"
        fontSize={7.2}
        className={className}
      />
    );
  }
  if (resolvedExt === ".c" || resolvedExt === ".h") {
    return (
      <LangBadgeSvg
        label="C"
        boxClassName="fill-slate-500/14 stroke-slate-600 dark:stroke-slate-400"
        textClassName="fill-slate-700 dark:fill-slate-200"
        fontSize={8.2}
        className={className}
      />
    );
  }
  if (resolvedExt === ".cpp" || resolvedExt === ".cc" || resolvedExt === ".cxx" || resolvedExt === ".hpp") {
    return (
      <LangBadgeSvg
        label="C+"
        boxClassName="fill-blue-600/14 stroke-blue-700 dark:stroke-blue-400"
        textClassName="fill-blue-700 dark:fill-blue-300"
        fontSize={7.1}
        className={className}
      />
    );
  }
  if (resolvedExt === ".cs") {
    return (
      <LangBadgeSvg
        label="C#"
        boxClassName="fill-purple-500/14 stroke-purple-600 dark:stroke-purple-400"
        textClassName="fill-purple-700 dark:fill-purple-300"
        fontSize={7.1}
        className={className}
      />
    );
  }
  if (resolvedExt === ".swift") {
    return (
      <LangBadgeSvg
        label="Sw"
        boxClassName="fill-orange-500/14 stroke-orange-600 dark:stroke-orange-400"
        textClassName="fill-orange-700 dark:fill-orange-300"
        fontSize={6.8}
        className={className}
      />
    );
  }
  if (resolvedExt === ".rb") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-rose-600 dark:text-rose-400", className)}>
        <path
          d="M4.6 3.1h6.8l2.4 3.2L8 13.4 2.2 6.3l2.4-3.2Z"
          className="fill-rose-500/15"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path d="M2.4 6.3h11.2M8 13.2 5.6 6.3 8 3.2l2.4 3.1L8 13.2Z" stroke="currentColor" strokeWidth="1" />
      </svg>
    );
  }
  if (resolvedExt === ".php") {
    return (
      <LangBadgeSvg
        label="php"
        boxClassName="fill-indigo-500/14 stroke-indigo-600 dark:stroke-indigo-400"
        textClassName="fill-indigo-700 dark:fill-indigo-300"
        fontSize={5.8}
        className={className}
      />
    );
  }
  if (resolvedExt === ".vue") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-emerald-600 dark:text-emerald-400", className)}>
        <path
          d="M2.1 3.3h2.8L8 8.7l3.1-5.4h2.8L8 13.4 2.1 3.3Z"
          className="fill-emerald-500/15"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path d="M4.9 3.3 8 8.7l3.1-5.4" stroke="currentColor" strokeWidth="1.15" strokeLinejoin="round" />
      </svg>
    );
  }
  if (resolvedExt === ".svelte") {
    return (
      <LangBadgeSvg
        label="Sv"
        boxClassName="fill-orange-500/15 stroke-orange-600 dark:stroke-orange-400"
        textClassName="fill-orange-700 dark:fill-orange-300"
        fontSize={7.1}
        className={className}
      />
    );
  }

  // 3. Web 标记与样式
  if (resolvedExt === ".html" || resolvedExt === ".htm" || resolvedExt === ".xml" || resolvedExt === ".pom") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-orange-600 dark:text-orange-400", className)}>
        <path d="M5.4 4.8 2.2 8l3.2 3.2M10.6 4.8 13.8 8l-3.2 3.2M9.1 3.5 6.9 12.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (resolvedExt === ".css" || resolvedExt === ".less") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-violet-600 dark:text-violet-400", className)}>
        <path d="M6.4 2.8 4.8 13.2M11.2 2.8 9.6 13.2M3 6h10.4M2.6 10H13" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (resolvedExt === ".scss" || resolvedExt === ".sass") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-pink-600 dark:text-pink-400", className)}>
        <path d="M6.4 2.8 4.8 13.2M11.2 2.8 9.6 13.2M3 6h10.4M2.6 10H13" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }

  // 4. 数据与配置
  if (resolvedExt === ".json" || resolvedExt === ".jsonc" || resolvedExt === ".json5") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-emerald-600 dark:text-emerald-400", className)}>
        <path
          d="M5.8 3.1c-1.1 0-1.6.55-1.6 1.6v1.6c0 .9-.4 1.45-1.3 1.7.9.25 1.3.8 1.3 1.7v1.6c0 1.05.5 1.6 1.6 1.6"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M10.2 3.1c1.1 0 1.6.55 1.6 1.6v1.6c0 .9.4 1.45 1.3 1.7-.9.25-1.3.8-1.3 1.7v1.6c0 1.05-.5 1.6-1.6 1.6"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (
    resolvedExt === ".yaml" ||
    resolvedExt === ".yml" ||
    resolvedExt === ".toml" ||
    resolvedExt === ".ini" ||
    resolvedExt === ".properties" ||
    resolvedExt === ".conf" ||
    resolvedExt === ".gradle" ||
    lower.endsWith("rc")
  ) {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-slate-600 dark:text-slate-400", className)}>
        <path d="M3 4.5h10M3 8h10M3 11.5h10" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" opacity="0.45" />
        <circle cx="5.5" cy="4.5" r="1.45" className="fill-background" stroke="currentColor" strokeWidth="1.25" />
        <circle cx="10.5" cy="8" r="1.45" className="fill-background" stroke="currentColor" strokeWidth="1.25" />
        <circle cx="6.8" cy="11.5" r="1.45" className="fill-background" stroke="currentColor" strokeWidth="1.25" />
      </svg>
    );
  }
  if (resolvedExt === ".sql" || resolvedExt === ".prisma" || resolvedExt === ".db" || resolvedExt === ".sqlite") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-cyan-600 dark:text-cyan-400", className)}>
        <ellipse cx="8" cy="4.2" rx="4.8" ry="1.8" className="fill-cyan-500/14" stroke="currentColor" strokeWidth="1.25" />
        <path d="M3.2 4.2v7.6c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8V4.2" stroke="currentColor" strokeWidth="1.25" />
        <path d="M3.2 8c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8" stroke="currentColor" strokeWidth="1.15" />
      </svg>
    );
  }
  if (resolvedExt === ".graphql" || resolvedExt === ".gql" || resolvedExt === ".proto") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-pink-600 dark:text-pink-400", className)}>
        <path
          d="M8 2.2 13 5.1v5.8L8 13.8 3 10.9V5.1L8 2.2Z"
          className="fill-pink-500/12"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path d="M8 2.4 3.2 10.7h9.6L8 2.4Z" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
      </svg>
    );
  }

  // 5. 文档与脚本
  if (resolvedExt === ".md" || resolvedExt === ".mdx" || resolvedExt === ".markdown") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-indigo-600 dark:text-indigo-400", className)}>
        <rect x="1.6" y="3.1" width="12.8" height="9.8" rx="1.8" className="fill-indigo-500/10" stroke="currentColor" strokeWidth="1.2" />
        <path
          d="M3.8 10.2V5.9l1.9 2.2 1.9-2.2v4.3M11.1 5.9v4M9.7 8.6l1.4 1.5 1.4-1.5"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (resolvedExt === ".sh" || resolvedExt === ".bash" || resolvedExt === ".zsh" || resolvedExt === ".fish" || resolvedExt === ".ps1" || resolvedExt === ".bat" || resolvedExt === ".cmd") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-teal-600 dark:text-teal-400", className)}>
        <rect x="2" y="2.8" width="12" height="10.4" rx="1.8" className="fill-teal-500/12" stroke="currentColor" strokeWidth="1.2" />
        <path d="m4.7 6.3 2.1 1.7-2.1 1.7M8.3 9.9h2.9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  // 6. 图形与媒体
  if (resolvedExt === ".svg") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-amber-600 dark:text-amber-400", className)}>
        <path d="M3.2 12.2C4.2 7.2 7 4.2 12.2 3.2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        <circle cx="3.2" cy="12.2" r="1.4" className="fill-amber-500/20" stroke="currentColor" strokeWidth="1.15" />
        <circle cx="12.2" cy="3.2" r="1.4" className="fill-amber-500/20" stroke="currentColor" strokeWidth="1.15" />
        <rect x="6.5" y="6.5" width="3" height="3" rx="0.6" className="fill-amber-500/25" stroke="currentColor" strokeWidth="1.15" />
      </svg>
    );
  }
  if (
    resolvedExt === ".png" ||
    resolvedExt === ".jpg" ||
    resolvedExt === ".jpeg" ||
    resolvedExt === ".gif" ||
    resolvedExt === ".webp" ||
    resolvedExt === ".ico" ||
    resolvedExt === ".avif" ||
    resolvedExt === ".bmp"
  ) {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-pink-600 dark:text-pink-400", className)}>
        <rect x="2" y="2.6" width="12" height="10.8" rx="1.8" className="fill-pink-500/10" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="5.6" cy="6" r="1.1" fill="currentColor" />
        <path d="m2.8 12.3 3.4-3.4 2.1 2 2.4-2.5 2.6 3.9" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (resolvedExt === ".csv" || resolvedExt === ".xlsx" || resolvedExt === ".xls") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-emerald-600 dark:text-emerald-400", className)}>
        <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.6" className="fill-emerald-500/10" stroke="currentColor" strokeWidth="1.2" />
        <path d="M2.4 6.2h11.2M2.4 9.8h11.2M6.4 6.2v7" stroke="currentColor" strokeWidth="1.1" />
      </svg>
    );
  }
  if (resolvedExt === ".pdf") {
    return (
      <LangBadgeSvg
        label="PDF"
        boxClassName="fill-rose-500/14 stroke-rose-600 dark:stroke-rose-400"
        textClassName="fill-rose-700 dark:fill-rose-300"
        fontSize={5.5}
        className={className}
      />
    );
  }
  if (resolvedExt === ".zip" || resolvedExt === ".tar" || resolvedExt === ".gz" || resolvedExt === ".tgz" || resolvedExt === ".jar") {
    return (
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-amber-700 dark:text-amber-400", className)}>
        <rect x="2.6" y="2.4" width="10.8" height="11.2" rx="1.6" className="fill-amber-500/10" stroke="currentColor" strokeWidth="1.2" />
        <path d="M8 2.6v1.6M8 5.6v1.4M8 8.4v1.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <rect x="6.5" y="10.4" width="3" height="2" rx="0.5" stroke="currentColor" strokeWidth="1.1" />
      </svg>
    );
  }

  // 7. 兜底通用文件图标
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground/80", className)}>
      <path
        d="M4 2.2h5.2L12.6 5.6v8.2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M9 2.4v3.4h3.4" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}
