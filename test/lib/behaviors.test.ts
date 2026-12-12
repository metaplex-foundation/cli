import { expect } from 'chai'

import {
  finalizeErrorHint,
  parseEndBehaviors,
  parseFailureReallocations,
  validateFailureReallocation,
  validateQuoteRouting,
} from '../../src/lib/genesis/behaviors.js'

const BUCKET_A = '11111111111111111111111111111111'
const BUCKET_B = 'So11111111111111111111111111111111111111112'

describe('genesis sale bucket behaviors', () => {
  describe('parseEndBehaviors', () => {
    it('builds SendQuoteTokenPercentage behaviors', () => {
      const [behavior] = parseEndBehaviors([`${BUCKET_A}:10000`])
      expect(behavior.__kind).to.equal('SendQuoteTokenPercentage')
      expect(behavior.percentageBps).to.equal(10_000)
      expect(String(behavior.destinationBucket)).to.equal(BUCKET_A)
    })

    it('rejects a malformed value', () => {
      expect(() => parseEndBehaviors([BUCKET_A])).to.throw(/Expected format/)
      expect(() => parseEndBehaviors([`${BUCKET_A}:10000:1`])).to.throw(/Expected format/)
    })

    it('rejects out-of-range percentages', () => {
      expect(() => parseEndBehaviors([`${BUCKET_A}:0`])).to.throw(/between 1 and 10000/)
      expect(() => parseEndBehaviors([`${BUCKET_A}:10001`])).to.throw(/between 1 and 10000/)
      expect(() => parseEndBehaviors([`${BUCKET_A}:50.5`])).to.throw(/between 1 and 10000/)
    })

    it('rejects an invalid address', () => {
      expect(() => parseEndBehaviors(['not-a-key:10000'])).to.throw(/Invalid destination bucket address/)
    })
  })

  describe('validateQuoteRouting', () => {
    it('accepts routing that totals 10000', () => {
      expect(() => validateQuoteRouting(parseEndBehaviors([`${BUCKET_A}:8000`, `${BUCKET_B}:2000`]))).to.not.throw()
    })

    it('rejects missing routing', () => {
      expect(() => validateQuoteRouting([])).to.throw(/IncompleteQuoteRouting, 277/)
    })

    it('rejects routing that does not total 10000', () => {
      expect(() => validateQuoteRouting(parseEndBehaviors([`${BUCKET_A}:5000`]))).to.throw(/got 5000/)
    })
  })

  describe('validateFailureReallocation', () => {
    it('needs nothing without a threshold', () => {
      expect(() => validateFailureReallocation(undefined, [])).to.not.throw()
    })

    it('requires a failure reallocation with a threshold', () => {
      expect(() => validateFailureReallocation('100', [])).to.throw(/MissingFailureReallocationBehavior, 278/)
    })

    it('requires the failure reallocation to total 10000', () => {
      const partial = parseFailureReallocations([`${BUCKET_A}:9000`])
      expect(() => validateFailureReallocation('100', partial)).to.throw(/IncompleteFailureReallocation, 280/)
    })

    it('accepts a complete failure reallocation', () => {
      const full = parseFailureReallocations([`${BUCKET_A}:5000`, `${BUCKET_B}:5000`])
      expect(full[0].__kind).to.equal('ReallocateBaseTokensOnFailure')
      expect(() => validateFailureReallocation('100', full)).to.not.throw()
    })
  })

  describe('finalizeErrorHint', () => {
    it('explains codes 277-280 in hex or decimal', () => {
      expect(finalizeErrorHint(new Error('custom program error: 0x115'))).to.match(/IncompleteQuoteRouting/)
      expect(finalizeErrorHint(new Error('custom program error: 278'))).to.match(/MissingFailureReallocationBehavior/)
      expect(finalizeErrorHint(new Error('custom program error: 0x118'))).to.match(/IncompleteFailureReallocation/)
    })

    it('returns undefined for other errors', () => {
      expect(finalizeErrorHint(new Error('custom program error: 0x1'))).to.equal(undefined)
      expect(finalizeErrorHint(new Error('something else'))).to.equal(undefined)
    })
  })
})
