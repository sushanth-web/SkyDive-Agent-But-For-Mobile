package expo.modules.screencontrol

import expo.modules.kotlin.modules.Package
import expo.modules.kotlin.modules.ModuleDefinition

class ScreenControlPackage : Package() {
  override val name = "ScreenControl"

  override fun createModules(): List<ModuleDefinition> {
    return listOf(ScreenControlModule())
  }
}