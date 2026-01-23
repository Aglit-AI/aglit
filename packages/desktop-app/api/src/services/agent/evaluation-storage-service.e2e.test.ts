/**
 * Integration test to create evaluation data for testing the evaluation tab
 */

import fetch from 'node-fetch';

const API_BASE = 'http://localhost:8081';

async function createTestEvaluationData() {
  console.log('🧪 Creating test evaluation data...');

  try {
    // Step 1: Create a new chat with Source Verifier agent
    console.log('📝 Creating new chat...');
    const createChatResponse = await fetch(`${API_BASE}/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Evaluation Test Chat',
        initialMessage: "Please confirm OpenAI's policy on how I can use generated images.",
        agentId: 'source-verifier-agent',
      }),
    });

    if (!createChatResponse.ok) {
      throw new Error(`Failed to create chat: ${createChatResponse.status}`);
    }

    const chatData = await createChatResponse.json();
    const chatId = chatData.chat.id;
    console.log(`✅ Created chat: ${chatId}`);

    // Step 2: Add an assistant response
    console.log('🤖 Adding assistant response...');
    await fetch(`${API_BASE}/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'assistant',
        content:
          "I'll inspect OpenAI's published policy on generated images and summarise the allowed and prohibited uses with citations.",
        timestamp: new Date().toISOString(),
      }),
    });

    // Step 3: Add a user follow-up
    console.log('👤 Adding user follow-up...');
    await fetch(`${API_BASE}/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'user',
        content:
          'Thanks. Please highlight key clauses about commercial usage and watermark requirements.',
        timestamp: new Date().toISOString(),
      }),
    });

    // Step 4: Add tool execution message with evaluation data
    console.log('🔧 Adding tool execution with evaluation...');
    const toolExecutionMessage = {
      type: 'tool',
      isHiddenFromUser: true,
      content: JSON.stringify({
        toolName: 'p1_system',
        result: {
          structuredContent: {
            summary: 'Policy analysis for OpenAI generated imagery usage',
            result:
              'Located OpenAI policy documentation, cited commercial use allowances, watermark expectations, and safety restrictions with direct links to source paragraphs.',
            toolsUsed: ['browse_website', 'download_file', 'extract_page_content'],
            confidenceScore: 0.87,
            normalizedScore: 0.87,
            feedback:
              'Excellent analysis! The agent successfully identified key UX issues including poor navigation structure, lack of mobile responsiveness, and unclear call-to-action buttons. The recommendations were specific and actionable.',
            conversationHistory: [
              {
                role: 'user',
                content: "Please confirm OpenAI's policy on how I can use generated images.",
              },
              {
                role: 'assistant',
                content:
                  "I'll inspect OpenAI's published policy on generated images and summarise the allowed and prohibited uses with citations.",
              },
              {
                role: 'user',
                content:
                  'Thanks. Please highlight key clauses about commercial usage and watermark requirements.',
              },
            ],
            completedAt: new Date().toISOString(),
            taskComplexity: 'medium',
            executionTime: '45 seconds',
            qualityMetrics: {
              thoroughness: 0.9,
              accuracy: 0.85,
              relevance: 0.88,
              actionability: 0.92,
            },
          },
        },
      }),
      timestamp: new Date().toISOString(),
    };

    await fetch(`${API_BASE}/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(toolExecutionMessage),
    });

    // Step 5: Create another evaluation entry with different data
    console.log('📝 Creating second evaluation chat...');
    const createChat2Response = await fetch(`${API_BASE}/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Stock Analysis Task',
        initialMessage: 'Find me the top performing tech stocks today.',
        agentId: 'source-verifier-agent',
      }),
    });

    const chat2Data = await createChat2Response.json();
    const chat2Id = chat2Data.chat.id;
    console.log(`✅ Created second chat: ${chat2Id}`);

    // Add messages and evaluation for second chat
    await fetch(`${API_BASE}/chats/${chat2Id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'assistant',
        content:
          "I'll download the Monteggia fracture radiograph, annotate the fracture, and return a marked-up image.",
        timestamp: new Date().toISOString(),
      }),
    });

    const toolExecution2Message = {
      type: 'tool',
      isHiddenFromUser: true,
      content: JSON.stringify({
        toolName: 'p1_system',
        result: {
          structuredContent: {
            summary: 'Medical image annotation completed',
            result:
              'Downloaded Monteggia fracture radiograph, highlighted fracture region with a bounding box, and returned annotated evidence.',
            toolsUsed: ['browse_website', 'download_file', 'desktop_annotation'],
            confidenceScore: 0.92,
            normalizedScore: 0.92,
            feedback:
              'Outstanding performance! Agent located the radiograph, produced a precise bounding box around the fracture, and shared the annotated evidence with supporting notes.',
            conversationHistory: [
              {
                role: 'user',
                content:
                  'Please download https://upload.wikimedia.org/wikipedia/commons/c/ca/Monteggia_Fracture.jpg and highlight the broken bone.',
              },
              {
                role: 'assistant',
                content:
                  "I'll fetch the radiograph, annotate the fracture site with a bounding box, and share the annotated image as evidence.",
              },
            ],
            completedAt: new Date(Date.now() - 1000 * 60 * 30).toISOString(), // 30 minutes ago
            taskComplexity: 'high',
            executionTime: '2 minutes 15 seconds',
            qualityMetrics: {
              thoroughness: 0.95,
              accuracy: 0.93,
              relevance: 0.9,
              actionability: 0.89,
            },
          },
        },
      }),
      timestamp: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
    };

    await fetch(`${API_BASE}/chats/${chat2Id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(toolExecution2Message),
    });

    // Step 6: Create a third evaluation with lower score
    console.log('📝 Creating third evaluation chat...');
    const createChat3Response = await fetch(`${API_BASE}/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Simple Math Question',
        initialMessage: 'What is 15 + 27?',
        agentId: 'executive-assistant',
      }),
    });

    const chat3Data = await createChat3Response.json();
    const chat3Id = chat3Data.chat.id;
    console.log(`✅ Created third chat: ${chat3Id}`);

    await fetch(`${API_BASE}/chats/${chat3Id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'assistant',
        content: '15 + 27 = 42',
        timestamp: new Date().toISOString(),
      }),
    });

    const toolExecution3Message = {
      type: 'tool',
      isHiddenFromUser: true,
      content: JSON.stringify({
        toolName: 'p1_system',
        result: {
          structuredContent: {
            summary: 'Basic arithmetic calculation completed',
            result: 'Correctly calculated 15 + 27 = 42',
            toolsUsed: [],
            confidenceScore: 0.65,
            normalizedScore: 0.65,
            feedback:
              'Task completed correctly but response was very brief. Could have provided more context about the calculation or offered to help with more complex math problems.',
            conversationHistory: [
              { role: 'user', content: 'What is 15 + 27?' },
              { role: 'assistant', content: '15 + 27 = 42' },
            ],
            completedAt: new Date(Date.now() - 1000 * 60 * 60).toISOString(), // 1 hour ago
            taskComplexity: 'low',
            executionTime: '3 seconds',
            qualityMetrics: {
              thoroughness: 0.5,
              accuracy: 1.0,
              relevance: 0.8,
              actionability: 0.3,
            },
          },
        },
      }),
      timestamp: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
    };

    await fetch(`${API_BASE}/chats/${chat3Id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(toolExecution3Message),
    });

    console.log('✅ Test evaluation data created successfully!');
    console.log('\n📊 Summary of created evaluation data:');
    console.log('1. UX Analysis Task - Score: 87% (Browser Explorer)');
    console.log('2. Stock Analysis Task - Score: 92% (Browser Explorer)');
    console.log('3. Math Calculation - Score: 65% (Executive Assistant)');
    console.log(
      '\n🔗 Now navigate to http://localhost:5173/agents and click on an agent to see the Evaluation tab!'
    );

    return {
      success: true,
      chats: [
        { id: chatId, title: 'Evaluation Test Chat', score: 87 },
        { id: chat2Id, title: 'Stock Analysis Task', score: 92 },
        { id: chat3Id, title: 'Simple Math Question', score: 65 },
      ],
    };
  } catch (error) {
    console.error('❌ Error creating test evaluation data:', error);
    throw error;
  }
}

// Run the test if called directly
if (require.main === module) {
  createTestEvaluationData()
    .then(result => {
      console.log('✅ Test completed successfully:', result);
      process.exit(0);
    })
    .catch(error => {
      console.error('❌ Test failed:', error);
      process.exit(1);
    });
}

export { createTestEvaluationData };

if (process.env.JEST_WORKER_ID) {
  describe('Evaluation storage seed (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
}
