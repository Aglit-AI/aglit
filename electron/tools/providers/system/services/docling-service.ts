import axios from 'axios';

interface ParseResponse {
  success: boolean;
  content?: string;
  metadata?: {
    source_url?: string;
    filename?: string;
    file_type?: string;
    content_length?: number;
    file_size?: number;
    pages?: number;
    total_citations?: number;
    citations_enabled?: boolean;
    parsing_method?: string;
  };
  citations?: Citation[];
  error?: string;
}

interface Citation {
  id: string;
  page: number;
  bbox?: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    width: number;
    height: number;
    coordinate_system: string;
  };
  text: string;
  text_snippet: string;
  item_type: string;
  char_span?: {
    start: number;
    end: number;
    length?: number;
  };
  source_url: string;
  extraction_timestamp?: string;
}

export class DoclingService {
  private baseUrl = 'http://127.0.0.1:8000';

  async parseFromUrl(url: string): Promise<ParseResponse> {
    try {
      const response = await axios.post(
        `${this.baseUrl}/parse/url`,
        {
          url: url,
        },
        {
          timeout: 60000, // 60 second timeout for document processing
          headers: {
            'Content-Type': 'application/json',
          },
        }
      );

      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      if (error.response?.status === 400) {
        return {
          success: false,
          error: error.response.data?.detail || 'Invalid URL or document format',
        };
      }

      return {
        success: false,
        error: `Document parsing failed: ${error.message}`,
      };
    }
  }

  async parseWithCitations(url: string, enableCitations: boolean = true): Promise<ParseResponse> {
    try {
      const response = await axios.post(`${this.baseUrl}/parse/cited`, 
        { 
          url,
          enable_citations: enableCitations
        },
        { timeout: 60000 }
      );
      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      if (error.response?.status === 400) {
        return {
          success: false,
          error: error.response.data?.detail || 'Invalid URL or document format',
        };
      }

      return {
        success: false,
        error: `Citation-enabled parsing failed: ${error.message}`,
      };
    }
  }

  async parseFromFile(filePath: string, fileName: string): Promise<ParseResponse> {
    try {
      const FormData = require('form-data');
      const fs = require('fs');

      const form = new FormData();
      form.append('file', fs.createReadStream(filePath), fileName);

      const response = await axios.post(`${this.baseUrl}/parse/upload`, form, {
        timeout: 60000,
        headers: {
          ...form.getHeaders(),
        },
      });

      return response.data;
    } catch (error: any) {
      if (error.code === 'ECONNREFUSED') {
        return {
          success: false,
          error:
            'Docling service is not running. Please start the service with: ./services/docling/start.sh',
        };
      }

      return {
        success: false,
        error: `Document parsing failed: ${error.message}`,
      };
    }
  }

  async checkServiceHealth(): Promise<{
    status: 'healthy' | 'unhealthy';
    service?: string;
    error?: string;
  }> {
    try {
      const response = await axios.get(`${this.baseUrl}/health`, {
        timeout: 5000,
      });

      return {
        status: response.data.status === 'healthy' ? 'healthy' : 'unhealthy',
        service: response.data.service,
      };
    } catch (error: any) {
      return {
        status: 'unhealthy',
        error:
          error.code === 'ECONNREFUSED'
            ? 'Service not running'
            : `Health check failed: ${error.message}`,
      };
    }
  }

  async getSupportedFormats(): Promise<string[]> {
    try {
      const response = await axios.get(`${this.baseUrl}/formats`, {
        timeout: 5000,
      });

      return response.data.supported_formats || [];
    } catch (error: any) {
      console.warn('Failed to get supported formats:', error.message);
      return ['.pdf', '.docx', '.pptx', '.xlsx', '.html', '.md', '.txt'];
    }
  }
}
