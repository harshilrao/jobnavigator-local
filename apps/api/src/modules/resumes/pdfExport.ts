import { chromium, Browser, Page } from 'playwright';

/**
 * Playwright browser pool singleton for efficient PDF export.
 * Reuses browser instances instead of launching new ones for each export.
 */
class BrowserPool {
  private browsers: Browser[] = [];
  private readonly maxBrowsers: number;
  private readonly browserOptions: { headless: boolean; args: string[] };
  private isShuttingDown = false;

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
        '--no-zygote',
        '--single-process',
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

    // Otherwise create a new browser if under limit
    if (this.browsers.length < this.maxBrowsers) {
      const browser = await chromium.launch(this.browserOptions);
      this.browsers.push(browser);

      // Handle browser disconnect
      browser.on('disconnected', () => {
        const idx = this.browsers.indexOf(browser);
        if (idx !== -1) this.browsers.splice(idx, 1);
      });

      return browser;
    }

    // Pool exhausted - wait for a browser to become available
    // Use the one with fewest pages
    if (bestBrowser) return bestBrowser;

    // Fallback: create emergency browser
    const browser = await chromium.launch(this.browserOptions);
    this.browsers.push(browser);
    browser.on('disconnected', () => {
      const idx = this.browsers.indexOf(browser);
      if (idx !== -1) this.browsers.splice(idx, 1);
    });
    return browser;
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
      const pageSize = options?.pageSize ?? 'A4';

      const pdfBuffer = await page.pdf({
        format: pageSize,
        printBackground: true,
        margin: {
          top: `${margins.top}mm`,
          right: `${margins.right}mm`,
          bottom: `${margins.bottom}mm`,
          left: `${margins.left}mm`,
        },
        preferCSSPageSize: true,
      });

      return Buffer.from(pdfBuffer);
    } finally {
      await page.close();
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
    this.isShuttingDown = true;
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