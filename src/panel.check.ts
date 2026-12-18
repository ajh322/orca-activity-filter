// `orca plugin check` / `orca plugin shot --scenario` render the panel once per scenario.
import { defineCheck } from 'orca/testing'
import { SAMPLE_FEED } from './sample'

export default defineCheck({
  empty: {},
  sample: { storage: { feed: SAMPLE_FEED } },
  all: { storage: { feed: SAMPLE_FEED, filter: { confirm: true, report: true, ai: true, none: true } } }
})
