/// <reference types="jest" />
import 'reflect-metadata';
import { ToolMatchingService } from './tool-matching-service';
import { ProviderTool } from './tool-provider-types';

// Mock dependencies
const mockSemanticService = {
  getEmbedding: jest.fn(),
  cosineSimilarity: jest.fn(),
  scoreSemanticSimilarity: jest.fn(),
  cacheEmbeddings: jest.fn().mockResolvedValue(undefined),
} as any;

describe('ToolMatchingService', () => {
  let service: ToolMatchingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ToolMatchingService(mockSemanticService);
  });

  describe('resolveCustomToolSampleUtterance', () => {
    const mockTool: ProviderTool = {
      id: 'mock_tool',
      name: 'mock_tool',
      providerId: 'local',
      providerName: 'local',
      providerType: 'local',
      sampleUtterances: [
        { utterance: 'start local dove' }, // Intentionally "dove" to test phonetic vs "dev"
        { utterance: 'display output' },
      ],
    };

    const allTools = [mockTool];

    beforeEach(async () => {
      // Setup default mock behavior
      mockSemanticService.getEmbedding.mockResolvedValue(new Float32Array([1, 0])); // Default dummy vector
      mockSemanticService.cosineSimilarity.mockReturnValue(0.1); // Default low match
    });

    it('should prefer exact matches', async () => {
      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'display output',
        allTools,
      });

      expect(result.matches).toHaveLength(1);
      expect(result.matchType).toBe('exact');
    });

    it('should use phonetic match for similar sounding words (dev vs dove)', async () => {
      // Mock semantic service to return low similarity for dev vs dove (assuming they are semantically distinct)
      mockSemanticService.cosineSimilarity.mockReturnValue(0.3);

      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'start local dev',
        allTools,
      });

      // "start local dev" vs "start local dove"
      // Token delta is 0. Jaro-Winkler + Soundex should be high.
      expect(result.matches).toHaveLength(1);
      expect(result.matches[0].name).toBe('mock_tool');
      expect(result.candidates?.[0].score).toBeGreaterThan(0.85);
    });

    it('should use semantic match for conceptually similar phrases (logs vs output)', async () => {
      // "show me logs" vs "display output"
      // Phonetically very different.

      // Mock semantic service to return high similarity
      mockSemanticService.getEmbedding.mockImplementation(async (text: string) => {
        if (text.includes('logs')) return new Float32Array([0.9, 0.1]);
        if (text.includes('output')) return new Float32Array([0.9, 0.15]);
        return new Float32Array([0, 0]);
      });
      mockSemanticService.cosineSimilarity.mockReturnValue(0.95);

      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'show me logs',
        allTools,
      });

      expect(result.matches).toHaveLength(1);
      expect(result.matchType).toBe('fuzzy');
      expect(result.candidates?.[0].score).toBe(0.95);
    });

    it('should combine scores using max strategy', async () => {
      // Let's test the Semantic winning case
      mockSemanticService.cosineSimilarity.mockReturnValue(0.9);

      // "apple banana cherry" (3) vs "start local dove" (3). Delta 0.
      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'apple banana cherry',
        allTools,
      });

      expect(result.matches).toHaveLength(1);
      expect(result.candidates?.[0].score).toBe(0.9);
    });

    it('should ignore semantic match if token count is vastly different', async () => {
      // "one two three four five six seven" (7 tokens) vs "start local dove" (3 tokens). Delta 4.
      mockSemanticService.cosineSimilarity.mockReturnValue(0.99); // Even if perfectly similar

      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'one two three four five six seven',
        allTools,
      });

      expect(result.matches).toHaveLength(0);
    });

    it('should match patterns and extract arguments', async () => {
      const spotifyTool: ProviderTool = {
        id: 'spotify',
        name: 'spotify',
        providerId: 'local',
        providerName: 'local',
        providerType: 'local',
        sampleUtterances: [
          {
            utterance: 'play {query} on spotify',
            spokenOverview: 'Playing {query} on Spotify',
            disableLLMFollowUp: true,
          },
        ],
      };

      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'play black pink on spotify',
        allTools: [spotifyTool],
      });

      expect(result.matches).toHaveLength(1);
      expect(result.matchType).toBe('pattern');
      expect(result.matchedArgs).toEqual({ query: 'black pink' });
      expect(result.matchedSpokenOverview).toBe('Playing black pink on Spotify');
      expect(result.matchedDisableLLMFollowUp).toBe(true);
    });

    it('should return fuzzy matches for close variants (open yahoo vs open yahho)', async () => {
      const yahooTool: ProviderTool = {
        id: 'custom_web_yahoo',
        name: 'custom_web_yahoo',
        providerId: 'local',
        providerName: 'local',
        providerType: 'local',
        sampleUtterances: [{ utterance: 'open yahoo' }],
      };

      mockSemanticService.cosineSimilarity.mockReturnValue(0.9);

      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'open yahho',
        allTools: [yahooTool],
      });

      expect(result.matches).toHaveLength(1);
      expect(result.matchType).toBe('fuzzy');
    });

    it('matches explicit news shortcut phrases and preserves fixedInputs', async () => {
      const yahooNewsTool: ProviderTool = {
        id: 'custom_web_yahoo',
        name: 'custom_web_yahoo',
        providerId: 'local',
        providerName: 'local',
        providerType: 'local',
        sampleUtterances: [
          {
            utterance: 'use yahoo news',
            fixedInputs: { action: 'latest_news' },
          },
        ],
      };

      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'use yahoo news',
        allTools: [yahooNewsTool],
      });

      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]?.id).toBe('custom_web_yahoo');
      expect(result.matchedFixedInputs).toEqual({ action: 'latest_news' });
    });
  });
});
