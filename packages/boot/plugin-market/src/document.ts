/** One index document whose plugins are available as a growing prefix, inline or page by page. */
import { MarketIndexError, type MarketIndex, type MarketIndexHeader, type MarketIndexMetadata, type MarketPlugin } from '@deepseek-ai/dsh-plugin-market-index'
import type { LocalizedText } from '@deepseek-ai/dsh-package-manifest'
import { MarketSearch } from './search.ts'

/** Pages fetched at once while a whole format-2 index loads. */
const PAGE_CONCURRENCY = 6

/** One index document with the plugins read so far. */
export interface IndexDocument {
  readonly title: LocalizedText
  readonly description?: LocalizedText | undefined
  readonly metadata: MarketIndexMetadata
  /** Unix milliseconds of the root read; page reads keep it. */
  readonly fetchedAt: number
  /** Loaded plugins, in index order. */
  readonly plugins: readonly MarketPlugin[]
  /** Number of plugins the index declares. */
  readonly pluginCount: number
  /** Whether every plugin is loaded. */
  readonly complete: boolean
  /**
   * Load plugins until at least `count` are available or the index ends.
   * @param count - number of plugins the caller needs.
   */
  ensure(count: number): Promise<void>
  /**
   * Load every plugin. A format-2 index whose pages hold a different number of plugins than its header declares fails
   * with `MarketIndexError`.
   */
  loadAll(): Promise<void>
  /** The search state over the loaded plugins. */
  search(): MarketSearch
}

/**
 * Wrap a format-1 index, whose root lists every plugin.
 * @param index - the validated index.
 * @param fetchedAt - Unix milliseconds of the read.
 * @returns the document with every plugin loaded.
 */
export function inlineDocument(index: MarketIndex, fetchedAt: number): IndexDocument {
  const search = new MarketSearch(index.metadata, index.plugins)
  return {
    title: index.title,
    ...index.description === undefined ? {} : { description: index.description },
    metadata: index.metadata,
    fetchedAt,
    plugins: index.plugins,
    pluginCount: index.plugins.length,
    complete: true,
    ensure: () => Promise.resolve(),
    loadAll: () => Promise.resolve(),
    search: () => search,
  }
}

/**
 * Wrap a format-2 header, whose pages are read on demand and kept for the document's lifetime.
 * @param header - the validated header with absolute page URLs.
 * @param fetchedAt - Unix milliseconds of the header read.
 * @param fetchPage - reads and validates one page.
 * @returns the document with no page loaded yet.
 */
export function pagedDocument(
  header: MarketIndexHeader,
  fetchedAt: number,
  fetchPage: (pageUrl: string) => Promise<readonly MarketPlugin[]>,
): IndexDocument {
  return new PagedDocument(header, fetchedAt, fetchPage)
}

class PagedDocument implements IndexDocument {
  private readonly pages: (readonly MarketPlugin[] | undefined)[]
  private loadedPages = 0
  private current: readonly MarketPlugin[] = []
  private cached: { readonly plugins: readonly MarketPlugin[]; readonly search: MarketSearch } | undefined
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly header: MarketIndexHeader,
    readonly fetchedAt: number,
    private readonly fetchPage: (pageUrl: string) => Promise<readonly MarketPlugin[]>,
  ) {
    this.pages = new Array<readonly MarketPlugin[] | undefined>(header.pages.length)
  }

  get title(): LocalizedText {
    return this.header.title
  }

  get description(): LocalizedText | undefined {
    return this.header.description
  }

  get metadata(): MarketIndexMetadata {
    return this.header.metadata
  }

  get plugins(): readonly MarketPlugin[] {
    return this.current
  }

  get pluginCount(): number {
    return this.header.pluginCount
  }

  get complete(): boolean {
    return this.loadedPages === this.header.pages.length
  }

  ensure(count: number): Promise<void> {
    return this.serialized(async () => {
      while (this.current.length < count && this.loadedPages < this.header.pages.length) {
        const page = await this.page(this.loadedPages)
        this.current = [...this.current, ...page]
        this.loadedPages += 1
      }
    })
  }

  loadAll(): Promise<void> {
    return this.serialized(async () => {
      if (this.complete) return
      await this.loadMissing()
      // Every page is loaded, so the page array has no holes.
      const plugins = (this.pages as readonly (readonly MarketPlugin[])[]).flat()
      if (plugins.length !== this.header.pluginCount) {
        throw new MarketIndexError('$.pluginCount', `must equal the ${String(plugins.length)} plugins of $.pages`)
      }
      this.current = plugins
      this.loadedPages = this.header.pages.length
    })
  }

  search(): MarketSearch {
    if (this.cached === undefined || this.cached.plugins !== this.current) {
      this.cached = { plugins: this.current, search: new MarketSearch(this.header.metadata, this.current) }
    }
    return this.cached.search
  }

  /** Preserve prefix order: one task at a time, while a failed task leaves the prefix as it was. */
  private serialized(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task)
    // A failed read must not block the next request; its caller sees the rejection.
    this.queue = run.catch(() => {})
    return run
  }

  private async loadMissing(): Promise<void> {
    const missing = this.header.pages.map((_url, index) => index).filter(index => this.pages[index] === undefined)
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = missing[cursor]
        if (index === undefined) return
        cursor += 1
        await this.page(index)
      }
    }
    await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, missing.length) }, worker))
  }

  private async page(index: number): Promise<readonly MarketPlugin[]> {
    const plugins = await this.fetchPage(this.header.pages[index] as string)
    this.pages[index] = plugins
    return plugins
  }
}
