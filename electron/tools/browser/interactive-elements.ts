// Indexed Interactive Elements System Types
export type LocatorMeta = {
  css?: string;
  role?: string;
  name?: string;
  xpath?: string;
  testId?: string;
  text?: string;
  pathSig: string[];
  hash: string;
};

export type IndexedElement = {
  index: number;
  type: string;              // e.g., <button>
  role?: string;
  label: string;             // short description the model sees
  indent: number;            // for hierarchy
  bbox: {x: number, y: number, w: number, h: number};
  locators: LocatorMeta[];
  isNew: boolean;
};

export type ElementQueryResult = {
  indexLike: number;
  label: string;
  score: number;
  locators: LocatorMeta[];
};

// Interactive Elements Collector and Resolver
export class InteractiveElementsCollector {
  private prevHashes = new Set<string>();

  async collectInteractiveElements(page: any): Promise<IndexedElement[]> {
    const indexed: IndexedElement[] = [];
    let index = 1;

    try {
      // Wait for page to be ready with actual content
      await page.waitForFunction(() => {
        return document.readyState === 'complete' && 
               document.body && 
               document.body.children.length > 0;
      }, { timeout: 3000 });

      // Use a single evaluate call to get all elements and their properties at once
      const elementsData = await page.evaluate(() => {
        const clickableSelectors = [
          'button', 'a[href]', 'input[type="button"]', 'input[type="submit"]', 'input[type="reset"]',
          '[role="button"]', '[role="link"]', '[role="menuitem"]', '[role="tab"]', '[role="option"]',
          '[tabindex]:not([tabindex="-1"])', '[onclick]', '[data-testid]', '[aria-label]'
        ];

        const elements = document.querySelectorAll(clickableSelectors.join(', '));
        const results: any[] = [];

        elements.forEach((element, i) => {
          // Skip if not visible
          const rect = element.getBoundingClientRect();
          const style = window.getComputedStyle(element);
          if (rect.width === 0 || rect.height === 0 || 
              style.display === 'none' || style.visibility === 'hidden') {
            return;
          }

          // Get all properties in one go
          const tagName = element.tagName.toLowerCase();
          const textContent = element.textContent?.trim() || '';
          const role = element.getAttribute('role') || '';
          const ariaLabel = element.getAttribute('aria-label') || '';
          const dataTestId = element.getAttribute('data-testid') || '';
          const id = element.getAttribute('id') || '';
          const href = element.getAttribute('href') || '';
          const type = element.getAttribute('type') || '';

          // Build label
          let label = textContent || ariaLabel || '';
          if (href && !label) label = href;
          if (type && !label) label = `${type} button`;
          if (!label) label = `${tagName} element`;
          label = label.substring(0, 60);

          // Build locators
          const locators: any[] = [];
          
          if (dataTestId) {
            locators.push({
              testId: dataTestId,
              pathSig: [tagName, `[data-testid="${dataTestId}"]`],
              hash: `${tagName}-testid-${dataTestId}`
            });
          }

          if (role && (ariaLabel || textContent)) {
            const name = ariaLabel || textContent;
            locators.push({
              role: role,
              name: name,
              pathSig: [tagName, `[role="${role}"]`],
              hash: `${role}-${name}`
            });
          }

          if (textContent) {
            locators.push({
              text: textContent,
              pathSig: [tagName, `text="${textContent}"`],
              hash: `${tagName}-text-${textContent}`
            });
          }

          // Generate simple CSS selector
          let cssSelector = '';
          if (id) {
            cssSelector = `#${id}`;
          } else if (dataTestId) {
            cssSelector = `[data-testid="${dataTestId}"]`;
          } else {
            cssSelector = tagName;
            if (element.className) {
              const classes = Array.from(element.classList).slice(0, 2).join('.');
              if (classes) cssSelector += `.${classes}`;
            }
          }

          if (cssSelector) {
            locators.push({
              css: cssSelector,
              pathSig: [tagName, cssSelector],
              hash: `${tagName}-css-${cssSelector}`
            });
          }

          // Compute hash for new element detection
          const hash = `${tagName}-${role}-${textContent}-${ariaLabel}-${dataTestId}`;

          results.push({
            index: i + 1,
            type: tagName,
            role: role || undefined,
            label,
            indent: 0,
            bbox: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
            locators,
            hash,
            isNew: true // Will be updated below
          });
        });

        return results;
      });

      // Process results and update new element detection
      elementsData.forEach((elementData: any) => {
        const isNew = !this.prevHashes.has(elementData.hash);
        
        const indexedElement: IndexedElement = {
          index: elementData.index,
          type: elementData.type,
          role: elementData.role,
          label: elementData.label,
          indent: elementData.indent,
          bbox: elementData.bbox,
          locators: elementData.locators,
          isNew
        };

        indexed.push(indexedElement);
      });

      // Update previous hashes
      this.prevHashes.clear();
      indexed.forEach(el => {
        el.locators.forEach(loc => this.prevHashes.add(loc.hash));
      });

      return indexed;

    } catch (error) {
      console.error('Error collecting interactive elements:', error);
      return [];
    }
  }

  createIndexMap(elements: IndexedElement[]): Map<number, IndexedElement> {
    return new Map(elements.map(el => [el.index, el]));
  }

  private async generateCSSSelector(element: any, tagName: string, id: string, dataTestId: string): Promise<string> {
    try {
      if (id) return `#${id}`;
      if (dataTestId) return `[data-testid="${dataTestId}"]`;
      
      // Generate a more specific selector
      const selector = await element.evaluate((el: Element, tag: string) => {
        if (el.id) return `#${el.id}`;
        if (el.getAttribute('data-testid')) return `[data-testid="${el.getAttribute('data-testid')}"]`;
        
        // Try to find a unique parent path
        const path: string[] = [];
        let current = el;
        
        while (current && current !== document.body) {
          let selector = current.tagName.toLowerCase();
          
          if (current.id) {
            selector = `#${current.id}`;
            path.unshift(selector);
            break;
          }
          
          if (current.className) {
            const classes = Array.from(current.classList).join('.');
            if (classes) selector += `.${classes}`;
          }
          
          // Add nth-child if needed
          const siblings = Array.from(current.parentElement?.children || []);
          const index = siblings.indexOf(current) + 1;
          if (siblings.length > 1) selector += `:nth-child(${index})`;
          
          path.unshift(selector);
          current = current.parentElement!;
          
          // Limit path depth
          if (path.length >= 3) break;
        }
        
        return path.join(' > ');
      }, tagName);
      
      return selector;
    } catch {
      return '';
    }
  }
}

export class InteractiveElementsResolver {
  async resolveLocator(page: any, meta: LocatorMeta, region?: any): Promise<any> {
    if (meta.testId) {
      return (region || page).getByTestId(meta.testId);
    }
    
    if (meta.role && meta.name) {
      return (region || page).getByRole(meta.role as any, { name: meta.name });
    }
    
    if (meta.text) {
      return (region || page).getByText(meta.text, { exact: true });
    }
    
    if (meta.css) {
      return (region || page).locator(meta.css);
    }
    
    if (meta.xpath) {
      return (region || page).locator(`xpath=${meta.xpath}`);
    }
    
    throw new Error("No usable locator found");
  }

  async clickByIndex(page: any, index: number, indexMap: Map<number, IndexedElement>, region?: any): Promise<boolean> {
    const element = indexMap.get(index);
    if (!element) {
      throw new Error(`Index ${index} not found in interactive elements`);
    }

    for (const meta of element.locators) {
      try {
        const locator = await this.resolveLocator(page, meta, region);
        await locator.first().click({ trial: true }); // Probe first
        await locator.first().click();
        return true;
      } catch (error) {
        // Try next locator
        continue;
      }
    }

    // Last resort: click by bounding box center
    const bbox = element.bbox;
    await page.mouse.click(bbox.x + bbox.w / 2, bbox.y + bbox.h / 2);
    return true;
  }

  async typeByIndex(page: any, index: number, text: string, indexMap: Map<number, IndexedElement>, region?: any): Promise<boolean> {
    const element = indexMap.get(index);
    if (!element) {
      throw new Error(`Index ${index} not found in interactive elements`);
    }

    for (const meta of element.locators) {
      try {
        const locator = await this.resolveLocator(page, meta, region);
        await locator.first().fill(text);
        return true;
      } catch (error) {
        // Try next locator
        continue;
      }
    }

    throw new Error(`Could not type into element at index ${index}`);
  }
}
