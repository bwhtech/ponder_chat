package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

// S3Client is the small slice of S3 that backups need. It has no delete on
// purpose: the bucket's lifecycle rules expire old backups, so the VM's key
// never needs (and should never get) s3:DeleteObject.
type S3Client interface {
	PutObject(ctx context.Context, key string, body io.ReadSeeker, size int64, meta map[string]string) error
	// CopyObject copies srcKey to dstKey server side, keeping its metadata.
	CopyObject(ctx context.Context, srcKey, dstKey string) error
	ListObjectsV2(ctx context.Context, prefix string) ([]S3Object, error)
	PresignGetObject(ctx context.Context, key string, ttl time.Duration) (string, error)
}

// S3Object is one listed object.
type S3Object struct {
	Key          string
	Size         int64
	LastModified time.Time
}

// AWSClient is the S3Client for AWS S3 and S3-compatible stores (R2, MinIO,
// Hetzner, B2) through aws-sdk-go-v2.
type AWSClient struct {
	client  *s3.Client
	presign *s3.PresignClient
	bucket  string
}

// NewS3Client builds an AWSClient from cfg. Empty access keys fall back to
// the SDK's default credential chain (env, shared files, instance role).
func NewS3Client(ctx context.Context, cfg config.S3Config) (*AWSClient, error) {
	if cfg.Bucket == "" {
		return nil, errors.New("backup: s3 bucket is empty")
	}
	region := cfg.Region
	if region == "" {
		region = "us-east-1"
	}
	opts := []func(*awsconfig.LoadOptions) error{awsconfig.WithRegion(region)}
	if cfg.AccessKeyID != "" || cfg.SecretAccessKey != "" {
		opts = append(opts, awsconfig.WithCredentialsProvider(
			credentials.NewStaticCredentialsProvider(cfg.AccessKeyID, cfg.SecretAccessKey, "")))
	}
	awsCfg, err := awsconfig.LoadDefaultConfig(ctx, opts...)
	if err != nil {
		return nil, fmt.Errorf("backup: load s3 config: %w", err)
	}
	client := s3.NewFromConfig(awsCfg, func(o *s3.Options) {
		if cfg.Endpoint != "" {
			o.BaseEndpoint = aws.String(cfg.Endpoint)
		}
		o.UsePathStyle = cfg.PathStyle
		// Default CRC checksums break several S3-compatible stores.
		o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
		o.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
	})
	return &AWSClient{client: client, presign: s3.NewPresignClient(client), bucket: cfg.Bucket}, nil
}

// PutObject uploads body as key with x-amz-meta-* headers from meta.
func (c *AWSClient) PutObject(ctx context.Context, key string, body io.ReadSeeker, size int64, meta map[string]string) error {
	_, err := c.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(c.bucket),
		Key:           aws.String(key),
		Body:          body,
		ContentLength: aws.Int64(size),
		ContentType:   aws.String("application/octet-stream"),
		Metadata:      meta,
	})
	if err != nil {
		return fmt.Errorf("backup: put s3://%s/%s: %w", c.bucket, key, err)
	}
	return nil
}

// CopyObject copies srcKey to dstKey in the same bucket.
func (c *AWSClient) CopyObject(ctx context.Context, srcKey, dstKey string) error {
	_, err := c.client.CopyObject(ctx, &s3.CopyObjectInput{
		Bucket:            aws.String(c.bucket),
		Key:               aws.String(dstKey),
		CopySource:        aws.String(c.bucket + "/" + escapeKey(srcKey)),
		MetadataDirective: types.MetadataDirectiveCopy,
	})
	if err != nil {
		return fmt.Errorf("backup: copy s3://%s/%s to %s: %w", c.bucket, srcKey, dstKey, err)
	}
	return nil
}

// ListObjectsV2 lists every object under prefix, following pagination.
func (c *AWSClient) ListObjectsV2(ctx context.Context, prefix string) ([]S3Object, error) {
	pages := s3.NewListObjectsV2Paginator(c.client, &s3.ListObjectsV2Input{
		Bucket: aws.String(c.bucket),
		Prefix: aws.String(prefix),
	})
	objects := []S3Object{}
	for pages.HasMorePages() {
		page, err := pages.NextPage(ctx)
		if err != nil {
			return nil, fmt.Errorf("backup: list s3://%s/%s: %w", c.bucket, prefix, err)
		}
		for _, obj := range page.Contents {
			objects = append(objects, S3Object{
				Key:          aws.ToString(obj.Key),
				Size:         aws.ToInt64(obj.Size),
				LastModified: aws.ToTime(obj.LastModified),
			})
		}
	}
	return objects, nil
}

// PresignGetObject returns a GET URL for key that expires after ttl.
func (c *AWSClient) PresignGetObject(ctx context.Context, key string, ttl time.Duration) (string, error) {
	req, err := c.presign.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(key),
	}, s3.WithPresignExpires(ttl))
	if err != nil {
		return "", fmt.Errorf("backup: presign s3://%s/%s: %w", c.bucket, key, err)
	}
	return req.URL, nil
}

// escapeKey URL-encodes each key segment for x-amz-copy-source.
func escapeKey(key string) string {
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}
