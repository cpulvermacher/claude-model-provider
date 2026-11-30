import type { Anthropic } from '@anthropic-ai/sdk';

export type Effort = NonNullable<Anthropic.OutputConfig['effort']>;

/** effort levels from lowest to highest */
const effortLevels: readonly Effort[] = [
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
];

/** supported effort levels, from lowest to highest; empty if unsupported */
export function getEffortLevels(
    capabilities: Anthropic.ModelCapabilities | null | undefined
): Effort[] {
    const effort = capabilities?.effort;
    return effort?.supported
        ? effortLevels.filter((level) => effort[level]?.supported)
        : [];
}

/**
 * The effort setting can be overridden per request via `modelOptions`, so
 * that other extensions can pick e.g. a lower effort for simple tasks.
 * Invalid values are ignored.
 */
export function resolveEffort(
    setting: Effort | 'default',
    modelOptions: { readonly [name: string]: unknown } | undefined
): Effort | 'default' {
    const effort = modelOptions?.effort;
    return isEffort(effort) ? effort : setting;
}

/** Builds the `output_config` request param, omitted if the model doesn't support the effort level. */
export function createEffortParams(
    supportedLevels: Effort[],
    effort: Effort | 'default'
): Pick<Anthropic.MessageCreateParamsStreaming, 'output_config'> {
    if (effort === 'default') {
        return {};
    }
    const clamped = clampEffort(effort, supportedLevels);
    return clamped ? { output_config: { effort: clamped } } : {};
}

/** highest supported level not above `requested`; undefined if there is none */
function clampEffort(
    requested: Effort,
    supported: Effort[]
): Effort | undefined {
    const maxIndex = effortLevels.indexOf(requested);
    return supported
        .filter((level) => effortLevels.indexOf(level) <= maxIndex)
        .at(-1);
}

function isEffort(value: unknown): value is Effort | 'default' {
    return value === 'default' || effortLevels.includes(value as Effort);
}
