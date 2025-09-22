import { create } from 'zustand';

export interface UserContext {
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

interface UserContextState {
  // State
  context: UserContext | null;
  isGathering: boolean;
  lastUpdated: number | null;

  // Actions
  getUserContext: () => Promise<UserContext>;
  clearContext: () => void;
  formatForSystemPrompt: (context?: UserContext) => string;

  // Internal actions
  setContext: (context: UserContext) => void;
  setGathering: (isGathering: boolean) => void;
}

export const useUserContextStore = create<UserContextState>((set, get) => ({
  // Initial state
  context: null,
  isGathering: false,
  lastUpdated: null,

  // Get the user's current context
  getUserContext: async () => {
    const { context, isGathering, lastUpdated } = get();

    // Return cached context if recent (within 1 hour) and not gathering
    if (context && lastUpdated && Date.now() - lastUpdated < 3600000 && !isGathering) {
      // Update current time even with cached context
      const updatedContext = {
        ...context,
        currentTime: getBasicContext().currentTime
      };
      get().setContext(updatedContext);
      return updatedContext;
    }

    // If already gathering, wait for completion
    if (isGathering) {
      await waitForGathering(get);
      return get().context || getBasicContext();
    }

    get().setGathering(true);

    try {
      const basicContext = getBasicContext();
      const location = await getLocationContext();

      const fullContext: UserContext = {
        ...basicContext,
        location,
      };

      get().setContext(fullContext);
      return fullContext;
    } catch (error) {
      console.warn('Failed to gather full user context:', error);
      const basicContext = getBasicContext();
      get().setContext(basicContext);
      return basicContext;
    } finally {
      get().setGathering(false);
    }
  },

  // Clear cached context (force refresh)
  clearContext: () => {
    set({
      context: null,
      lastUpdated: null
    });
  },

  // Format context for system prompt
  formatForSystemPrompt: (context?: UserContext) => {
    const contextToUse = context || get().context;
    if (!contextToUse) return '';

    let prompt = `Current user context:\n`;
    prompt += `- Current time: ${contextToUse.currentTime}\n`;
    prompt += `- Timezone: ${contextToUse.timezone}\n`;
    prompt += `- Locale: ${contextToUse.locale}\n`;

    if (contextToUse.location) {
      const locationParts = [contextToUse.location.city, contextToUse.location.country]
        .filter(Boolean);

      if (locationParts.length > 0) {
        prompt += `- Location: ${locationParts.join(', ')}\n`;
      }
    }

    return prompt;
  },

  // Set context and update timestamp
  setContext: (context: UserContext) => {
    set({
      context,
      lastUpdated: Date.now()
    });
  },

  // Set gathering state
  setGathering: (isGathering: boolean) => {
    set({ isGathering });
  }
}));

// Helper function to get basic context (timezone, time, locale)
function getBasicContext(): UserContext {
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

// Helper function to get location context
async function getLocationContext(): Promise<UserContext['location'] | undefined> {
  try {
    if (!navigator.geolocation) {
      console.log('Geolocation not supported');
      return undefined;
    }

    return await getLocationWithTimeout();
  } catch (error) {
    console.log('Location context unavailable:', error);
    return undefined;
  }
}

// Get location with timeout
async function getLocationWithTimeout(): Promise<UserContext['location'] | undefined> {
  return Promise.race([
    getLocationInternal(),
    new Promise<undefined>((_, reject) =>
      setTimeout(() => reject(new Error('Location timeout')), 3000)
    )
  ]);
}

// Internal location gathering logic
async function getLocationInternal(): Promise<UserContext['location'] | undefined> {
  const position = await getCurrentPosition();
  const location = await reverseGeocode(
    position.coords.latitude,
    position.coords.longitude
  );
  return location;
}

// Get current geolocation position
function getCurrentPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(position),
      (error) => reject(new Error(`Geolocation error: ${error.message}`)),
      {
        timeout: 10000,
        enableHighAccuracy: false,
        maximumAge: 300000, // 5 minutes
      }
    );
  });
}

// Reverse geocode coordinates to location
async function reverseGeocode(lat: number, lon: number): Promise<ReverseGeocodeResponse> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);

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

// Wait for gathering process to complete
async function waitForGathering(get: () => UserContextState): Promise<void> {
  while (get().isGathering) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}