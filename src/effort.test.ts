import type { Anthropic } from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';

import { createEffortParams, getEffortLevels, resolveEffort } from './effort';

const supported = { supported: true };

describe('getEffortLevels', () => {
    it('reads the supported effort levels', () => {
        const capabilities = {
            effort: {
                supported: true,
                low: supported,
                medium: supported,
                high: supported,
                xhigh: null,
                max: supported,
            },
        } as unknown as Anthropic.ModelCapabilities;

        expect(getEffortLevels(capabilities)).toEqual([
            'low',
            'medium',
            'high',
            'max',
        ]);
    });

    it('treats missing capabilities as unsupported', () => {
        expect(getEffortLevels(null)).toEqual([]);
    });

    it('ignores effort levels if effort is unsupported', () => {
        const capabilities = {
            effort: {
                supported: false,
                low: supported,
                medium: supported,
                high: supported,
                xhigh: null,
                max: supported,
            },
        } as unknown as Anthropic.ModelCapabilities;

        expect(getEffortLevels(capabilities)).toEqual([]);
    });
});

describe('resolveEffort', () => {
    it('uses the setting without modelOptions', () => {
        expect(resolveEffort('high', undefined)).toBe('high');
    });

    it('lets a valid modelOptions effort override the setting', () => {
        expect(resolveEffort('high', { effort: 'low' })).toBe('low');
    });

    it('ignores an invalid modelOptions effort', () => {
        expect(resolveEffort('high', { effort: 'extreme' })).toBe('high');
    });
});

describe('createEffortParams', () => {
    const allLevels = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

    it('omits effort for the default setting', () => {
        expect(createEffortParams([...allLevels], 'default')).toEqual({});
    });

    it('sets a supported effort level', () => {
        expect(createEffortParams([...allLevels], 'xhigh')).toEqual({
            output_config: { effort: 'xhigh' },
        });
    });

    it('omits effort if the model does not support it', () => {
        expect(createEffortParams([], 'high')).toEqual({});
    });

    it('falls back to the closest lower supported effort level', () => {
        expect(
            createEffortParams(['low', 'medium', 'high', 'max'], 'xhigh')
        ).toEqual({ output_config: { effort: 'high' } });
    });

    it('omits effort if no supported level is at or below it', () => {
        expect(createEffortParams(['medium', 'high'], 'low')).toEqual({});
    });
});
