# On-device RAG for web pages in Firefox

I'm testing whether Firefox can answer questions about a page more accurately while sending fewer tokens to the model. I kept Firefox’s existing page extractor, preserved code, and retried unusually short reads with the full page. If the text fit within 20,000 characters, I returned it whole. For longer pages, I used SQLite’s BM25 ranking to select relevant passages with nearby context.

**Both prototypes retrieved the target evidence for 68 of 69 questions across 19 live pages.** My version returned 4.8% fewer tokens on average and took 52 ms per lookup at the median, down from 63 ms. These tests measured whether the evidence reached the model. Answer accuracy still needs a separate evaluation.

[Firefox patch](https://github.com/tshasan/firefox/commit/35369de6c65aeb366a40981e76ec2c9cd238fdd7) · [Per-question results](results.csv) · [Download the interactive comparison](https://raw.githubusercontent.com/tshasan/firefox/tunderstanding-results/tools/page-retrieval-eval/explorer.html)

## What changed

Florian’s prototype uses page landmarks and heading metadata to extract and organize content. Both versions use BM25. I tested how far the existing extractor could go with a smaller tool description and two changes to extraction.

- **Keep code.** Dropping code removed build commands and examples on GitHub and in the Rust Book.
- **Retry sparse reads.** If extraction returned fewer than 2,000 characters, I retried with boilerplate removal disabled and kept the longer result. This recovered both missing recipe answers. The threshold needs broader testing.

The linked patch contains the retrieval implementation. The experiment also normalized generated same-page links to keep repeated reads stable. I tested code preservation, the retry rule, and the 20,000-character first read separately. The patch defaults to 10,000 characters with chunking disabled.

## Results

All three versions used the same 600,000-character extraction setting and 20,000-character limit for the returned text. The first set had 45 questions. The second had 24 new questions on 12 of the same pages.

| Version | First set | New questions | Median lookup | Mean result tokens | Tool definition tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Florian’s prototype | 44/45 | 24/24 | 63 ms | 4,081 | 629 |
| Linked patch with test settings | 39/45 | 22/24 | 58 ms | 3,583 | 229 |
| Patch with code and selective retry | 44/45 | 24/24 | 52 ms | 3,886 | 229 |

The linked patch alone returned less text partly because it lost evidence. Preserving code and retrying sparse reads recovered seven targets. On the 24 new questions alone, the prototype used 0.6% fewer result tokens than Florian’s. The most consistent saving came from shortening the tool definition by 400 tokens.

<details>
<summary>How the measurements work</summary>

- I ran both implementations against the same foreground tabs in Firefox Nightly 164.0a1 using disposable profiles. A hit required two target phrases to appear in order in one passage, separated by at most 200 normalized characters. All targets were visible in the rendered pages.
- I counted returned text and the compact JSON tool definition separately with `o200k_base`. The result counts exclude the common tool envelope. The definition is counted once per inclusion, which depends on the request format and caching. These figures do not predict the total billed tokens for a conversation.
- Times cover local extraction and retrieval, excluding navigation and model generation. Each case ran once per method in rotating order. The latency figures are directional.
- At the default 300,000-character extraction setting, both Florian and the selective retry approach scored 42/45. Both missed two late passages in [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html). Raising the input limit recovered those passages while keeping the output limit fixed.
- I also tried giving the strongest three matches nearby context, then prioritizing other direct matches. That reached 45/45 during development, but produced about three times as many separate excerpts. It tied on the new questions. I would keep the original ordering for now.
- The [interactive comparison](explorer.html) runs locally after download. Its 300k prototype columns replay captured extractions. In the 600k development run, only the alternative ordering uses replay. All four methods ran live for the 24 new questions.
- The [CSV](results.csv) covers the 69 live lookups per version in the table. It contains the questions, page URLs, retrieval outcomes, timings and token counts. The sample was small, manually chosen and English only.

</details>

## Next experiment

Compare generated answers against the same reference answers at several token budgets. Track factual accuracy, supporting evidence, follow-up reads and total input tokens per correct answer. Evaluate summaries separately for coverage of the page’s main ideas.
