package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// 两个 ID 均已限定为 ASCII 十六进制摘要。独立投影，绝不向 Edge 暴露私有登记。
func (s dshState) releaseRecord(image *dshImage) []byte {
	return fmt.Appendf(nil, `{"schemaVersion":1,"deploymentId":%q,"imageId":%q}`+"\n", s.deploymentID(), image.ID)
}

// 在已核验的 access/<id> 内对账。private current 是唯一权威，旧 release 只可能
// 等于它，或等于上一次成功版本（私有登记已落盘、发布前中断）。绝不从 pending 推算。
func (s dshState) reconcileRelease(publish bool) (bool, error) {
	target := filepath.Join(s.Data, "access", s.InstanceID, "release.json")
	old, err := readDSHFile(target, 0644)
	missing := os.IsNotExist(err)
	if err != nil && !missing {
		return false, err
	}
	if missing && !publish {
		return false, nil
	}
	if s.Current == nil {
		return false, errors.New("实例尚无确认版本，拒绝接管 release.json")
	}
	want := s.releaseRecord(s.Current)
	if bytes.Equal(old, want) {
		return true, nil
	}
	if !missing && (s.Previous == nil || !bytes.Equal(old, s.releaseRecord(s.Previous))) {
		return false, errors.New("实例 release.json 与私有登记不符，拒绝覆盖")
	}
	if err := publishDSHFile(filepath.Join(s.Data, ".auriga-dsh"), target, want, 0644); err != nil {
		return false, fmt.Errorf("镜像已确认但发布 release.json 失败，请检查 status 并用 start 重试对账：%w", err)
	}
	return true, nil
}
