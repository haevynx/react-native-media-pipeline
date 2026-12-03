require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "MediaPipeline"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/react-native-media-pipeline/react-native-media-pipeline"
  s.license      = package["license"]
  s.authors      = { "react-native-media-pipeline" => "maintainers@mediapipeline.dev" }

  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/react-native-media-pipeline/react-native-media-pipeline.git", :tag => "#{s.version}" }

  s.source_files  = "ios/*.{h,m,mm,swift}"
  s.exclude_files = "ios/Package.swift"
  s.library       = "sqlite3"
  s.swift_version = "5.9"

  install_modules_dependencies(s)
end
