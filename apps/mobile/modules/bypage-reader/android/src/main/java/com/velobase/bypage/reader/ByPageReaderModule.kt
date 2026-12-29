package com.velobase.bypage.reader

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ByPageReaderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ByPageReader")
    Constant("layoutVersion") { 2 }
    Constant("inlineSelectionVersion") { 1 }
    Constant("mediaVersion") { 1 }
    Constant("referencesVersion") { 1 }
    Constant("progressSliderVersion") { 1 }
    View(ReaderView::class) {
      Events(
        "onPageChange", "onInteractionChange", "onCenterTap", "onSelect",
        "onHighlightPress", "onBoundary", "onImagePress", "onImageError", "onReferencePress"
      )
      Prop("chapterJSON") { view: ReaderView, value: String -> view.chapterJSON = value }
      Prop("anchorJSON") { view: ReaderView, value: String -> view.anchorJSON = value }
      Prop("effect") { view: ReaderView, value: String -> view.effect = value }
      Prop("clearSelectionNonce") { view: ReaderView, value: Int -> view.clearSelectionNonce = value }
      OnViewDidUpdateProps { view: ReaderView -> view.update() }
      OnViewDestroys { view: ReaderView -> view.dispose() }
    }
    View(ProgressSlider::class) {
      Name("ProgressSlider")
      Events("onValueChange")
      Prop("contentJSON") { view: ProgressSlider, value: String -> view.update(value) }
      AsyncFunction("getValue") { view: ProgressSlider -> view.snapshot() }
    }
  }
}
