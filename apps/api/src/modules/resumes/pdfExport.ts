import { chromium, type Browser, type Page } from 'playwright';

/**
 * Playwright browser pool singleton for efficient PDF export.
 * Reuses browser instances instead of launching new ones for each export.
 */
class BrowserPool {
  private browsers: Browser[] = [];
  private readonly maxBrowsers: number;
  private readonly browserOptions: { headless: boolean; args: string[] };

  constructor() {
    this.maxBrowsers = parseInt(process.env.PLAYWRIGHT_MAX_BROWSERS || '2', 10);
    this.browserOptions = {
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--disable-gpu',
        '--no-first-run',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
    };
  }

  /**
   * Get a browser instance from the pool or create a new one.
   */
  async getBrowser(): Promise<Browser> {
    // Find an available browser (one with fewest pages)
    let bestBrowser: Browser | null = null;
    let minPages = Infinity;

    for (const browser of this.browsers) {
      const pages = browser.contexts().flatMap(c => c.pages());
      if (pages.length < minPages) {
        minPages = pages.length;
        bestBrowser = browser;
      }
    }

    // If we have an available browser with capacity, use it
    if (bestBrowser && minPages < 5) {
      return bestBrowser;
    }

    if (bestBrowser && this.browsers.length >= this.maxBrowsers) return bestBrowser;

    try {
      const browser = await chromium.launch({
        ...this.browserOptions,
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      });
      this.browsers.push(browser);
      browser.on('disconnected', () => {
        this.browsers = this.browsers.filter(entry => entry !== browser);
      });
      return browser;
    } catch (error) {
      if (error instanceof Error && error.message.includes("Executable doesn't exist")) {
        throw new Error('Chromium is required for PDF export. Run npx playwright install chromium on the machine running the API.');
      }
      throw error;
    }
  }

  /**
   * Create a new page with standard settings for PDF generation.
   */
  async newPage(browser: Browser): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 1600 },
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false,
      colorScheme: 'light',
      javaScriptEnabled: false,
    });

    const page = await context.newPage();

    // Set default timeout
    page.setDefaultTimeout(60000);

    return page;
  }

  /**
   * Export HTML to PDF using a pooled browser.
   */
  async exportHtmlToPdf(
    html: string,
    options?: {
      margins?: { top: number; right: number; bottom: number; left: number };
      pageSize?: 'A4' | 'Letter';
      waitForSelector?: string;
      timeout?: number;
    }
  ): Promise<Buffer> {
    const browser = await this.getBrowser();
    const page = await this.newPage(browser);

    try {
      // Resume documents render locally, including styles and system fonts.
      await page.route(/^https?:/i, route => route.abort());
      // Set content and wait for network idle
      await page.setContent(html, {
        waitUntil: 'networkidle',
        timeout: options?.timeout ?? 60000,
      });

      // Optional: wait for specific selector (e.g., for fonts to load)
      if (options?.waitForSelector) {
        await page.waitForSelector(options.waitForSelector, { timeout: 5000 }).catch(() => {});
      }

      // Small delay to ensure fonts/styles are rendered
      await page.waitForTimeout(100);

      const margins = options?.margins ?? { top: 20, right: 20, bottom: 20, left: 20 };
      const pageSize = options?.pageSize ?? 'Letter';

      const pdfBuffer = await page.pdf({
        format: pageSize,
        printBackground: true,
        margin: {
          top: `${margins.top}mm`,
          right: `${margins.right}mm`,
          bottom: `${margins.bottom}mm`,
          left: `${margins.left}mm`,
        },
        preferCSSPageSize: false,
      });

      return Buffer.from(pdfBuffer);
    } finally {
      await page.context().close();
    }
  }

  /**
   * Get pool statistics for monitoring.
   */
  getStats(): { browserCount: number; totalPages: number } {
    let totalPages = 0;
    for (const browser of this.browsers) {
      totalPages += browser.contexts().flatMap(c => c.pages()).length;
    }
    return { browserCount: this.browsers.length, totalPages };
  }

  /**
   * Gracefully shut down all browsers.
   */
  async shutdown(): Promise<void> {
    await Promise.all(
      this.browsers.map(browser => browser.close().catch(() => {}))
    );
    this.browsers = [];
  }
}

// Export singleton instance
export const browserPool = new BrowserPool();

// Re-export types for convenience
export type { Browser, Page };

/**
 * Convenience function for direct PDF export (backwards compatible).
 * Uses the singleton browser pool.
 */
export async function exportHtmlToPdf(
  html: string,
  options?: {
    margins?: { top: number; right: number; bottom: number; left: number };
    pageSize?: 'A4' | 'Letter';
    waitForSelector?: string;
    timeout?: number;
  }
): Promise<Buffer> {
  return browserPool.exportHtmlToPdf(html, options);
}

/**
 * Initialize the browser pool (call at app startup).
 * Pre-warms browsers for faster first export.
 */
export async function initializeBrowserPool(): Promise<void> {
  // Pre-warm one browser
  await browserPool.getBrowser();
  console.log('[PDF] Browser pool initialized');
}

/**
 * Shutdown the browser pool (call at app shutdown).
 */
export async function shutdownBrowserPool(): Promise<void> {
  await browserPool.shutdown();
  console.log('[PDF] Browser pool shut down');
}
