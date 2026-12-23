import { BaseAnthropic } from '@anthropic-ai/sdk';
import { Messages } from '@anthropic-ai/sdk/resources/messages';
import { Models } from '@anthropic-ai/sdk/resources/models';

export { type Anthropic, APIUserAbortError } from '@anthropic-ai/sdk';

/** Only includes the APIs we use. The SDK's `Anthropic` class is much larger. */
export class AnthropicClient extends BaseAnthropic {
    messages = new Messages(this);
    models = new Models(this);
}
