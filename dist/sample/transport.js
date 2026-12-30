import { SAMPLE_NOTICE, withSampleNotice } from "./notice.js";
// The registry adds the sample-data notice to every reply a tool gives. Some
// errors never reach a tool: the MCP SDK answers malformed inputs, or an
// unknown tool name, by itself. This wraps the transport's send so that those
// tool errors carry the notice too. Only the stdio entry uses it, in sample mode.
/** Makes every tool error the transport sends end with the sample-data notice. */
export function addSampleNoticeToToolErrors(transport) {
    const send = transport.send.bind(transport);
    transport.send = (message, options) => send(withNoticeOnToolError(message), options);
    return transport;
}
/** A tool error is the only reply with `isError`; one that has the notice already is left as it is. */
export function withNoticeOnToolError(message) {
    if (!("result" in message))
        return message;
    const result = message.result;
    if (result.isError !== true || !Array.isArray(result.content))
        return message;
    const hasNotice = result.content.some((item) => item?.text === SAMPLE_NOTICE);
    if (hasNotice)
        return message;
    return { ...message, result: withSampleNotice(result) };
}
