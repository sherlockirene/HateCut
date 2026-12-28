import { speechRequest } from "./nativeSpeechQueue";
import type { ReviewKey, ReviewRequest, SpeechIssueFilter, SpeechIssuePage, SpeechReviewDetail } from "../shared/speechReview";

export function readSpeechIssuePage(path: string, filter: SpeechIssueFilter, offset: number) {
  return speechRequest<SpeechIssuePage>(path, { op: "issues", ...filter, offset, limit: 20 });
}

export function readSpeechReviewDetail(path: string, key: ReviewKey) {
  return speechRequest<SpeechReviewDetail>(path, { op: "review_detail", ...key });
}

export function resolveSpeechReview(path: string, request: ReviewRequest) {
  return speechRequest<void>(path, { op: "resolve_review", request });
}
