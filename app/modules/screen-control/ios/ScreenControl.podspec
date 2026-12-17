require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name         = 'ScreenControl'
  s.version      = package['version']
  s.summary      = package['description']
  s.description  = package['description']
  s.homepage     = package['homepage']
  s.license      = package['license']
  s.author       = package['author']
  s.platforms    = { :ios => '13.0', :tvos => '13.0' }
  s.source       = { :git => 'https://github.com/expo/expo.git', :tag => "v#{s.version}" }
  s.source_files = 'ScreenControl/**/*.{h,m,swift}'
  s.dependency 'ExpoModulesCore'
  s.swift_version = '5.4'
end