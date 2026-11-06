require 'spec_helper'
require_relative '../generated/desktop/lib/agate'

RSpec.describe 'CreateChat' do
  it 'creates a chat with root agent' do
    base = ENV['AGLIT_DESKTOP_BASE_URL']
    if base.nil? || base.empty?
      port = ENV['SERVER_PORT'] || ENV['PORT']
      base = "http://127.0.0.1:#{port}" if port
    end

    config = Agate::Configuration.new
    config.base_path = base if base && !base.empty?
    api = Agate::ChatsApi.new(Agate::ApiClient.new(config))

    body = Agate::CreateChatRequest.new(employeeId: 'root-agent', initialText: 'Hello from sdk-ruby test')
    resp = api.create_chat(body)
    expect(resp).not_to be_nil
  end
end
