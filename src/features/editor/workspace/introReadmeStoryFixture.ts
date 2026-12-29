// Storybook-only native results from src-tauri/resources/intro-demo:
// register recording.flac, then track put-document using script.json + timing.json
// (48 kHz frame boundaries). Follow intro_demo.rs for headings, cuts, move and snapshots.
// Capture timeline document, snapshot list and track waveform. For the restore story,
// run document align on “我重新问”, delete the whole cue, then run restore_delete with a
// selection for “我重新问。”; record before/after and timeline cut-audio --detail.
// Replace the media path with its basename; the project and its cached media are not shipped.
import audioUrl from "../../../../src-tauri/resources/intro-demo/recording.flac?url";
import type { CutAudioPlan, DeletedView } from "../../../shared/cutAudio";
import type { MainSequenceDocument } from "../../../shared/mainSequence";
import type { MediaAsset } from "../../../shared/multitrack";
import fixture from "./introReadmeStoryFixture.json";

export const introStoryAudioUrl = audioUrl;
export const introStoryAsset = fixture.asset as MediaAsset;
export const introStoryOriginal = fixture.original as MainSequenceDocument;
export const introStoryFirstCut = fixture.firstCut as MainSequenceDocument;
export const introStoryRough = fixture.rough as MainSequenceDocument;
export const introStoryFine = fixture.fine as MainSequenceDocument;
export const introStoryRestored = fixture.restored as MainSequenceDocument;
export const introStoryWaveforms = { [introStoryAsset.id]: { [fixture.cut.stream]: fixture.peaks } };
export const introStoryVersions = fixture.versions;
export const introStoryRestoreTraceId = fixture.restoreTraceId;
export const introStoryCut = { ...fixture.cut, waveformSpan: fixture.cut.display } as CutAudioPlan;
export const introStoryDeleted = fixture.deleted as DeletedView;
export const introStoryPrecise = fixture.precise as MainSequenceDocument;
export const introStoryPreciselyRestored = fixture.preciselyRestored as MainSequenceDocument;
export const introStoryPreciseRestoreId = fixture.preciseRestoreTraceId;
export const introStoryPreciseCut = { ...fixture.preciseCut, waveformSpan: fixture.preciseCut.display } as CutAudioPlan;
export const introStoryPreciseDeleted = fixture.preciseDeleted as DeletedView;
export const introStoryRestoreSelection = fixture.restoreSelection;
export const introStoryRestoreExcerpt = fixture.restoreExcerpt;


// Readme outline scene: titles authored via native timeline edit / set_structure
// on the existing demo cues, level 2, without touching their text or audio.
const subheadings: Readonly<Record<string, NonNullable<MainSequenceDocument["words"][number]["heading"]>>> =
  fixture.outlineSubheadings as Readonly<Record<string, NonNullable<MainSequenceDocument["words"][number]["heading"]>>>;
export const introStoryOutline: MainSequenceDocument = { ...introStoryFine,
  words: introStoryFine.words.map(word => {
    const heading = word.wordId ? subheadings[word.wordId] : undefined;
    return heading ? { ...word, heading } : word;
  }),
};
