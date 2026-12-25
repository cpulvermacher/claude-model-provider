# Change Log

## [0.7.0]
- Update Anthropic API SDK to 1.24.0, otherwise the same as 0.6.5.

## [0.6.5] (pre-release)
- Update Anthropic API SDK to 1.23.0:
  - API errors now show a readable message instead of raw JSON.
  - Responses that stall for 5 minutes now fail with an error instead of hanging.
  - The API key is now sent in the `Authorization` header instead of `X-Api-Key`, which may matter if you use a proxy.
- Fix error on Opus/Sonnet 5.5+ and Fable 5.1+ when an extension requires a tool call. Claude is now instructed to call a tool instead of being forced to, so a call is no longer guaranteed on any model.
- Reduce bundle size.
- Switch to trusted publishing.

## [0.6.3]
Same as 0.6.2.

## [0.6.2] (pre-release)
- Throw error on safety refusals from Fable, Opus 5+, or Sonnet 5.5+. Previously an empty response was returned.
- Append a visible `[Response truncated: ...]` marker when a response hits the output token limit.
- Update Anthropic API SDK to 0.131.0.

## [0.6.1]
Same as 0.6.0.

Breaking change compared to last stable release 0.4.1:
Enables prompt caching for the request prefix, which greatly reduces costs on multi-turn conversions, but somewhat *increases* costs for single-shot use.
If you mainly use this provider for sending single requests from the other extensions, it may be better to disable the `Claude-model-provider: Prompt Caching` setting.

## [0.6.0] (pre-release)
- Use accurate token count for larger inputs (>60% of input token maximum), quick estimate for smaller.
- Fix token count for image data.
- Rename Reset API Key command to Update API Key and avoid deleting existing if no new key is entered.

## [0.5.0] (pre-release)

- Enable Anthropic prompt caching for the request prefix (tool definitions and prior messages), reducing cost on multi-turn conversations. Can be disabled via the `Claude-model-provider: Prompt Caching` setting.
- Update Anthropic API SDK to 0.110.0.

## [0.4.1]
Same as 0.4.0.

## [0.4.0] (pre-release)

- Add tool calling support, to fix using the models within the Chat sidebar. Models can now be used in Ask, Agent, or Plan mode.
- Add image input support.

## [0.3.4]

- Use token limits reported by the API instead of hardcoded values per model family. Newer models such as Claude Sonnet 4.6 and Opus 4.8 now allow up to 872,000 input tokens.
- Update Anthropic API SDK.

## [0.3.3]

- Update Anthropic API SDK.

## [0.3.2]

- Update anthropic API sdk, adds support for Claude Opus 4.6.
- Add extension icon.

## [0.3.1]

- Fix error handling for reset API key command.

## [0.3.0]

- Add error handling for e.g. wrong API keys.
- Add `Claude Model Provider: Reset API Key` command.

## [0.2.0]

- First release.
