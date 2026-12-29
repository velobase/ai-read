Pod::Spec.new do |s|
  s.name = 'ByPageBilling'
  s.version = '0.1.0'
  s.summary = 'ByPage direct App Store billing'
  s.description = 'StoreKit 2 purchases and transaction recovery.'
  s.license = 'MIT'
  s.author = 'ByPage'
  s.homepage = 'https://github.com/velobase/ai-read'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'StoreKit'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
