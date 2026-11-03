#!/usr/bin/env ruby
# Prepare a private project referencing the original admitted Dev sources/cache.
# This never modifies the source project, Pods, profiles or native libraries.
require 'xcodeproj'
require 'fileutils'
require 'json'
require 'shellwords'

ios, output, firefox = ARGV.map { |p| File.expand_path(p) }
abort 'Expected original iOS root, empty output, and compiled Firefox package root' unless ARGV.length == 3
abort 'Preserve existing project output' if File.exist?(File.join(output, 'AglitAI.xcodeproj'))
project = Xcodeproj::Project.open(File.join(ios, 'AglitAI.xcodeproj'))
project.files.each do |file|
  next if ['BUILT_PRODUCTS_DIR', 'SDKROOT', 'DEVELOPER_DIR'].include?(file.source_tree)
  original = file.real_path.to_s
  file.source_tree = '<absolute>'
  file.path = original
end
app = project.targets.find { |t| t.name == 'AglitAI' } or abort 'Missing original AglitAI target'
project.build_configurations.each do |config|
  config.build_settings['SRCROOT'] = ios
  config.build_settings['PROJECT_DIR'] = ios
end
project.targets.each do |target|
  target.build_configurations.each do |config|
    %w[SWIFT_OBJC_BRIDGING_HEADER CODE_SIGN_ENTITLEMENTS].each do |key|
      value = config.build_settings[key]
      config.build_settings[key] = File.join(ios, value) if value && !value.start_with?('/', '$')
    end
  end
  target.shell_script_build_phases.each do |phase|
    phase.shell_script = phase.shell_script.gsub('${PROJECT_DIR}', ios).gsub('$(PROJECT_DIR)', ios).gsub('$PROJECT_DIR', ios).gsub('${SRCROOT}', ios).gsub('$(SRCROOT)', ios).gsub('$SRCROOT', ios)
    phase.shell_script = "cd #{Shellwords.escape(ios)}\n" + phase.shell_script
  end
end
%w[MobileVitreModule.swift MobileVitreModule.m NativeOpenSourceNotices.txt].each do |name|
  ref = project.files.find { |f| File.basename(f.path || '') == name } or abort "Missing #{name}"
  replacement = File.join(output, 'overlay', name)
  abort "Missing overlay #{name}" unless File.file?(replacement)
  ref.path = replacement
end
project.targets.each do |target|
  target.build_configurations.each do |config|
    original = config.build_settings['INFOPLIST_FILE']
    if original
      replacement = File.join(output, 'overlay', target.name + '-Info.plist')
      abort "Missing overlay Info for #{target.name}" unless File.file?(replacement)
      config.build_settings['INFOPLIST_FILE'] = replacement
    end
  end
end
debug = File.join(firefox, 'compiler', 'debug')
modules = File.join(firefox, 'compiler', 'out', 'Intermediates.noindex', 'GeneratedModuleMaps-iphoneos')
objects = %w[WebEngine Common Dip SwiftyBeaver GCDWebServers].map { |n| File.join(debug, n + '.o') }
objects.each do |path|
  abort "Missing original compiled object #{path}" unless File.file?(path)
  ref = project.main_group.new_file(path)
  ref.last_known_file_type = 'compiled.mach-o.objfile'
  app.frameworks_build_phase.add_file_reference(ref)
end
sentry = project.main_group.new_file(File.join(debug, 'Sentry.framework'))
app.frameworks_build_phase.add_file_reference(sentry)
embed = app.copy_files_build_phases.find { |phase| phase.dst_subfolder_spec == '10' }
embed ||= app.new_copy_files_build_phase('Embed Firefox prototype dependency')
embed.dst_subfolder_spec = '10'
embed.add_file_reference(sentry).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
bundle = project.main_group.new_file(File.join(debug, 'GCDWebServer_GCDWebServers.bundle'))
app.resources_build_phase.add_file_reference(bundle)
app.build_configurations.each do |config|
  settings = config.build_settings
  settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = Array(settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] || '$(inherited)') + ['AGLIT_FIREFOX_PROTOTYPE']
  settings['SWIFT_INCLUDE_PATHS'] = Array(settings['SWIFT_INCLUDE_PATHS'] || '$(inherited)') + [debug]
  settings['FRAMEWORK_SEARCH_PATHS'] = Array(settings['FRAMEWORK_SEARCH_PATHS'] || '$(inherited)') + [debug]
  settings['OTHER_SWIFT_FLAGS'] = Array(settings['OTHER_SWIFT_FLAGS'] || '$(inherited)') + ['-Xcc', "-fmodule-map-file=#{modules}/GCDWebServers.modulemap"]
  settings['OTHER_LDFLAGS'] = Array(settings['OTHER_LDFLAGS'] || '$(inherited)') + ['-lz']
end
project.save(File.join(output, 'AglitAI.xcodeproj'))
scheme = 'AglitAI.xcodeproj/xcshareddata/xcschemes/AglitAI.xcscheme'
FileUtils.mkdir_p(File.dirname(File.join(output, scheme)))
FileUtils.cp(File.join(ios, scheme), File.join(output, scheme))
workspace = Xcodeproj::Workspace.new(nil)
workspace << File.join(output, 'AglitAI.xcodeproj')
workspace << File.join(ios, 'Pods/Pods.xcodeproj')
workspace.save_as(File.join(output, 'AglitAI.xcworkspace'))
%w[Pods AglitAI NotificationService VoiceLiveActivity .xcode.env .xcode.env.local Podfile Podfile.lock Podfile.properties.json].each do |name|
  source = File.join(ios, name)
  destination = File.join(output, name)
  File.symlink(source, destination) if File.exist?(source) && !File.exist?(destination)
end
puts JSON.generate({project: output, originalSources: ios, firefoxObjects: objects, originalProjectModified: false})
