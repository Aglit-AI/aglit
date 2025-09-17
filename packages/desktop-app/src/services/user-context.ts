/**
 * User Context Service
 * Gathers contextual information about the user (timezone, location, etc.)
 */

interface UserContext {
  timezone: string;
  timezoneOffset: number;
  currentTime: string;
  locale: string;
  location?: {
    city?: string;
    country?: string;
    countryCode?: string;
  };
}

interface GeolocationPosition {
  coords: {
    latitude: number;
    longitude: number;
  };
}

interface ReverseGeocodeResponse {
  city?: string;
  country?: string;
  countryCode?: string;
}

class UserContextService {
  private context: UserContext | null = null;
  private isGathering = false;

  /**
   * Get the user's current context
   */
  async getUserContext(): Promise<UserContext> {
    if (this.context && this.isRecentContext()) {
      return this.context;
    }

    if (this.isGathering) {
      // Wait for the current gathering process to complete
      await this.waitForGathering();
      return this.context || this.getBasicContext();
    }

    this.isGathering = true;
    
    try {
      const basicContext = this.getBasicContext();
      const location = await this.getLocationContext();
      
      this.context = {
        ...basicContext,
        location,
      };
      
      return this.context;
    } catch (error) {
      console.warn('Failed to gather full user context:', error);
      this.context = this.getBasicContext();
      return this.context;
    } finally {
      this.isGathering = false;
    }
  }

  /**
   * Get basic context (timezone, time, locale) - always available
   */
  private getBasicContext(): UserContext {
    const now = new Date();
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locale = navigator.language || 'en-US';
    
    return {
      timezone,
      timezoneOffset: now.getTimezoneOffset(),
      currentTime: now.toLocaleString(locale, {
        timeZone: timezone,
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
      }),
      locale,
    };
  }

  /**
   * Get location context (requires user permission)
   */
  private async getLocationContext(): Promise<UserContext['location'] | undefined> {
    try {
      // Check if geolocation is supported
      if (!navigator.geolocation) {
        console.log('Geolocation not supported');
        return undefined;
      }

      // Add overall timeout for the entire location gathering process
      const locationPromise = this.getLocationWithTimeout();
      
      return await locationPromise;
    } catch (error) {
      console.log('Location context unavailable:', error.message);
      return undefined;
    }
  }

  /**
   * Get location with a strict timeout to prevent hanging
   */
  private async getLocationWithTimeout(): Promise<UserContext['location'] | undefined> {
    return Promise.race([
      this.getLocationInternal(),
      new Promise<undefined>((_, reject) => 
        setTimeout(() => reject(new Error('Location timeout')), 3000) // 3 second max
      )
    ]);
  }

  /**
   * Internal location gathering logic
   */
  private async getLocationInternal(): Promise<UserContext['location'] | undefined> {
    // Get position with timeout
    const position = await this.getCurrentPosition();
    
    // Reverse geocode to get city/country
    const location = await this.reverseGeocode(
      position.coords.latitude,
      position.coords.longitude
    );
    
    return location;
  }

  /**
   * Get current geolocation position
   */
  private getCurrentPosition(): Promise<GeolocationPosition> {
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (position) => resolve(position),
        (error) => reject(new Error(`Geolocation error: ${error.message}`)),
        {
          timeout: 10000, // 10 seconds
          enableHighAccuracy: false,
          maximumAge: 300000, // 5 minutes
        }
      );
    });
  }

  /**
   * Reverse geocode coordinates to location
   * Uses a free, privacy-friendly geocoding service
   */
  private async reverseGeocode(lat: number, lon: number): Promise<ReverseGeocodeResponse> {
    try {
      // Using Nominatim (OpenStreetMap) API - free and privacy-friendly
      // Add timeout to prevent hanging on CSP-blocked requests
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000); // 2 second timeout
      
      const response = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&zoom=10&addressdetails=1`,
        {
          headers: {
            'User-Agent': 'EnterpriseDesktop/1.0',
          },
          signal: controller.signal,
        }
      );
      
      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`Geocoding failed: ${response.status}`);
      }

      const data = await response.json();
      
      return {
        city: data.address?.city || data.address?.town || data.address?.village,
        country: data.address?.country,
        countryCode: data.address?.country_code?.toUpperCase(),
      };
    } catch (error) {
      console.warn('Reverse geocoding failed:', error);
      return {};
    }
  }

  /**
   * Check if the current context is recent (within 1 hour)
   */
  private isRecentContext(): boolean {
    if (!this.context) return false;
    
    // For now, we'll refresh context every time to get current time
    // In the future, we could cache timezone/location for longer
    return false;
  }

  /**
   * Wait for gathering process to complete
   */
  private async waitForGathering(): Promise<void> {
    while (this.isGathering) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  /**
   * Format context for system prompt
   */
  formatForSystemPrompt(context: UserContext): string {
    let prompt = `Current user context:\n`;
    prompt += `- Current time: ${context.currentTime}\n`;
    prompt += `- Timezone: ${context.timezone}\n`;
    prompt += `- Locale: ${context.locale}\n`;
    
    if (context.location) {
      const locationParts = [context.location.city, context.location.country]
        .filter(Boolean);
      
      if (locationParts.length > 0) {
        prompt += `- Location: ${locationParts.join(', ')}\n`;
      }
    }
    
    return prompt;
  }

  /**
   * Clear cached context (force refresh)
   */
  clearContext(): void {
    this.context = null;
  }
}

// Export singleton instance
export const userContextService = new UserContextService();
export type { UserContext };